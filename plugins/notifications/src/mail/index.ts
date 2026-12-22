import type { ForumApiService, ForumAuth, ForumResult } from '@pluxum/core'
import { failure, type ForumNotification, type Principal } from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { eq } from 'drizzle-orm'
import type { Transporter } from 'nodemailer'
import { z } from 'zod'
import {
	escapeHtml,
	maskEmail,
	normalizeEmail,
	notificationMail,
	type MailSite,
} from './compose.ts'
import { migrationsDir } from '../migrations.ts'
import { ForumMailConfig, isSendable } from './config.ts'
import { mailPreferences, mailTables } from './database.ts'
import { fromOf, MailQueue, smtpTransport, type MailSender } from './smtp.ts'
import { MAIL_LOCALES, type MailLocale } from './templates.ts'

export { maskEmail, normalizeEmail, notificationMail } from './compose.ts'
export type { MailMessage } from './compose.ts'
export { ForumMailConfig } from './config.ts'
export { mailSchema, mailTables, type MailTables } from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const MAIL_MIGRATIONS_DIR = migrationsDir('mail')

/** The extension's ID: UI slot contributor ID and `/api/forum/ext/:extId` segment. */
export const MAIL_EXT_ID = 'forum-mail'
export const MAIL_CHANNEL_ID = 'forum-mail.smtp'
/** Secret record (in this plugin's namespace) holding the SMTP password. */
export const SMTP_PASSWORD_KEY = 'smtp-password'

const [chinese, english] = MAIL_LOCALES
const MailLocaleOrDefault = z.union([z.literal(chinese), z.literal(english), z.null()])

export const MailAddressResult = z.object({
	/** Whether the forum sends mail at all right now. */
	available: z.boolean(),
	/** The address the identity provider gave at the latest login; null when it shares none. */
	email: z.string().nullable(),
	/** Whether the account wants notification mail (on unless switched off). */
	enabled: z.boolean(),
	/** The account's language override, or null to use the site default. */
	locale: MailLocaleOrDefault,
})
export type MailAddressResult = z.infer<typeof MailAddressResult>

const EmptyInput = z.object({})
const PreferenceInput = z.union([
	z.object({ enabled: z.boolean(), locale: MailLocaleOrDefault.optional() }),
	z.object({ enabled: z.boolean().optional(), locale: MailLocaleOrDefault }),
])

/** What other parts of the host may ask of the running mail plugin (`Services['mail']`). */
export type MailApi = Readonly<{
	/**
	 * Sends a test message to the account's own address and waits for the SMTP server's answer.
	 * Rejects with the reason when it cannot be sent; answers with the masked address.
	 */
	sendTest(userId: string): Promise<Readonly<{ to: string }>>
}>

declare module '@pluxum/sdk' {
	interface Services {
		mail: MailApi
	}
}

/**
 * Email over SMTP: a notification channel that mails each notification to its recipient at the
 * address their identity provider vouches for (the forum keeps no addresses of its own), unless
 * they switched mail off on their profile page.
 *
 * Contributes:
 * - `notificationChannels` (`forum-mail.smtp`), queued so a slow server never holds up a write;
 * - `extActions` under `/api/forum/ext/forum-mail/{address,preference}`;
 * - `uiSlots` (`user.profile.tabs`): the on/off switch on one's own profile page;
 * - a transactional mailer registered on `auth` for account emails.
 */
export class ForumMailPlugin extends definePlugin({
	id: 'mail',
	inject: ['forum', 'api', 'auth'],
	provides: 'mail',
	config: ForumMailConfig,
	database: mailTables,
}) {
	private transport: Transporter | undefined
	private queue!: MailQueue

	override async setup(): Promise<MailApi> {
		this.queue = new MailQueue(
			() => this.sender(),
			(error, message) =>
				this.ctx.log.warn('notification mail was not sent', {
					error,
					to: maskEmail(message.to),
				}),
		)
		this.forum.registerUserRemoval({
			id: `${MAIL_EXT_ID}.removal`,
			remove: async ({ userId }) => {
				await this.ctx.db.delete(mailPreferences).where(eq(mailPreferences.userId, userId))
			},
		})
		const auth: ForumAuth = this.auth
		// Account mail (reset links, change notices) for Pluxum Accounts, through Pluxum Auth.
		auth.registerMailer({
			canSend: () => this.available(),
			sendTransactional: (input) => this.sendTransactional(input),
		})
		await this.reconnect(this.ctx.config)
		this.ctx.onConfigChange(async (next) => {
			await this.reconnect(next)
		})
		this.ctx.onDispose(async () => {
			const dropped = this.queue.stop()
			if (dropped > 0) this.ctx.log.warn('stopped with notification mail unsent', { dropped })
			await this.queue.idle().catch(() => {})
			this.transport?.close()
			this.transport = undefined
		})

		this.forum.registerNotificationChannel({
			id: MAIL_CHANNEL_ID,
			deliver: (notification) => this.deliver(notification),
		})
		this.forum.registerUiSlots({ id: MAIL_EXT_ID, slots: ['user.profile.tabs'] })
		this.registerActions(this.api)
		return { sendTest: (userId) => this.sendTest(userId) }
	}

	private registerActions(api: ForumApiService): void {
		api.registerExtAction({
			extId: MAIL_EXT_ID,
			action: 'address',
			method: 'GET',
			login: true,
			input: EmptyInput,
			output: MailAddressResult,
			handle: ({ principal }) => this.address(principal),
		})
		api.registerExtAction({
			extId: MAIL_EXT_ID,
			action: 'preference',
			method: 'POST',
			login: true,
			input: PreferenceInput,
			output: MailAddressResult,
			handle: ({ principal, input }) => this.setPreferences(principal, input),
		})
	}

	// ── Sending ─────────────────────────────────────────────────────────────────────────────

	/** Whether mail can go out: switched on, complete settings and a transport. */
	private available(): boolean {
		return this.transport !== undefined
	}

	/** Links in mail start at the forum's public address, set once in Pluxum Auth. */
	private site(): MailSite {
		return { name: this.forum.site().name, url: this.auth.publicOrigin() ?? undefined }
	}

	private templatesFor(locale: MailLocale) {
		return locale === 'en' ? this.ctx.config.templatesEn : this.ctx.config.templatesZhCN
	}

	private sender(): MailSender | null {
		const transport = this.transport
		if (!transport) return null
		const from = fromOf(this.ctx.config, this.site().name)
		return async (message) => {
			await transport.sendMail({ from, ...message })
		}
	}

	/** Rebuilds the transport for `config` and the password in secrets. */
	private async reconnect(config: Readonly<ForumMailConfig>): Promise<void> {
		this.transport?.close()
		this.transport = undefined
		if (!isSendable(config)) return
		const password = await this.ctx.secrets.get(SMTP_PASSWORD_KEY)
		if (config.username !== '' && password === null) {
			this.ctx.log.warn('SMTP needs a login but no password is set; mail stays off')
			return
		}
		this.transport = smtpTransport(config, password)
	}

	private async deliver(notification: ForumNotification): Promise<void> {
		if (!this.available()) return
		const [contact, preferences] = await Promise.all([
			this.forum.contactEmail(notification.recipientId),
			this.preferencesOf(notification.recipientId),
		])
		const email = contact === null ? null : normalizeEmail(contact)
		if (email === null || !preferences.enabled) return
		const locale = preferences.locale ?? this.ctx.config.defaultLocale
		const message = notificationMail(
			email,
			notification,
			this.site(),
			locale,
			this.templatesFor(locale),
		)
		if (!this.queue.push(message)) {
			throw new Error('The mail queue is full')
		}
	}

	/**
	 * Queues one plain-text mail that is not a notification (password reset and the like). It
	 * goes out whatever the recipient's notification preference says. False when mail is off,
	 * the address is invalid or the queue is full.
	 */
	private sendTransactional(
		input: Readonly<{ to: string; subject: string; text: string }>,
	): boolean {
		if (!this.available()) return false
		const to = normalizeEmail(input.to)
		if (to === null) return false
		const html = `<pre style="font-family:inherit;white-space:pre-wrap">${escapeHtml(input.text)}</pre>`
		return this.queue.push({ to, subject: input.subject, text: input.text, html })
	}

	/** Past the queue, which only logs failures: the admin is waiting for the server's answer. */
	private async sendTest(userId: string): Promise<Readonly<{ to: string }>> {
		const send = this.sender()
		if (!send) throw new Error('Mail is switched off or its SMTP settings are incomplete')
		const [contact, preferences] = await Promise.all([
			this.forum.contactEmail(userId),
			this.preferencesOf(userId),
		])
		const to = contact === null ? null : normalizeEmail(contact)
		if (to === null) throw new Error('Your account has no email address')
		const site = this.site().name
		const [subject, text] =
			(preferences.locale ?? this.ctx.config.defaultLocale) === 'en'
				? [`Test mail from ${site}`, `Mail from ${site} works.`]
				: [`${site} 测试邮件`, `${site} 的邮件发送正常。`]
		await send({ to, subject, text, html: `<p>${escapeHtml(text)}</p>` })
		return { to: maskEmail(to) }
	}

	// ── Preference ──────────────────────────────────────────────────────────────────────────

	private async preferencesOf(userId: string) {
		const [row] = await this.ctx.db
			.select({ enabled: mailPreferences.enabled, locale: mailPreferences.locale })
			.from(mailPreferences)
			.where(eq(mailPreferences.userId, userId))
		return row ?? { enabled: true, locale: null }
	}

	private async stateOf(userId: string): Promise<MailAddressResult> {
		const [email, preferences] = await Promise.all([
			this.forum.contactEmail(userId),
			this.preferencesOf(userId),
		])
		return { available: this.available(), email, ...preferences }
	}

	/** Where the signed-in account's notification mail goes, and whether it wants it. */
	private async address(principal: Principal): Promise<ForumResult<MailAddressResult>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		return Result.ok(await this.stateOf(userId))
	}

	/** Updates only the fields the account chose. */
	private async setPreferences(
		principal: Principal,
		input: z.infer<typeof PreferenceInput>,
	): Promise<ForumResult<MailAddressResult>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const { enabled, locale } = input
		const updatedAt = new Date()
		await this.ctx.db
			.insert(mailPreferences)
			.values({ userId, enabled: enabled ?? true, locale: locale ?? null, updatedAt })
			.onConflictDoUpdate({
				target: mailPreferences.userId,
				set: { enabled, locale, updatedAt },
			})
		return Result.ok(await this.stateOf(userId))
	}
}

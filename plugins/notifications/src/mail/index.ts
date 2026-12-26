import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { ForumApiService, ForumAuth, ForumResult } from '@pluxum/core'
import { failure, isEntityId, type ForumNotification, type Principal } from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { eq } from 'drizzle-orm'
import type { Transporter } from 'nodemailer'
import { z } from 'zod'
import {
	layout,
	linkTo,
	mailSiteOf,
	maskEmail,
	normalizeEmail,
	notificationMail,
	textPanel,
	type MailMessage,
	type MailSite,
} from './compose.ts'
import { migrationsDir } from '../migrations.ts'
import { ForumMailConfig, isSendable } from './config.ts'
import { mailPreferences, mailTables } from './database.ts'
import { fromOf, MailQueue, smtpTransport, type MailSender } from './smtp.ts'
import {
	defaultTemplatesFor,
	MAIL_LOCALES,
	renderTemplate,
	type MailLocale,
	type MailTemplates,
} from './templates.ts'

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
/** Secret record (in this plugin's namespace) holding the HMAC key for unsubscribe links. */
export const UNSUBSCRIBE_SECRET_KEY = 'unsubscribe-secret'

/**
 * The web app's page behind unsubscribe links: opening it only asks, and its form or a mail client's
 * one-click POST (RFC 8058) unsubscribes.
 */
export const UNSUBSCRIBE_PATH = '/unsubscribe'

export type UnsubscribeScope = 'mail' | 'digest'

const UnsubscribeTokenInput = z.object({ token: z.string().min(1).max(512) })
const UnsubscribeCheckOutput = z.object({
	valid: z.boolean(),
	scope: z.enum(['mail', 'digest']).nullable(),
})
const UnsubscribeDoneOutput = z.object({
	ok: z.boolean(),
	scope: z.enum(['mail', 'digest']).nullable(),
})

const MailLocaleOrDefault = z.enum(MAIL_LOCALES).nullable()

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
	/** Sends one digest email via the low-priority digest queue; resolves true only after SMTP succeeds. */
	sendDigest(message: MailMessage): Promise<boolean>
	/** Builds a signed one-click unsubscribe URL for a user and scope, or null without publicOrigin. */
	unsubscribeUrl(userId: string, scope: UnsubscribeScope): Promise<string | null>
	/** Returns the user's effective mail locale override (or null for default). */
	localeOf(userId: string): Promise<MailLocale>
	/** Registers the callback run when a signed digest unsubscribe link is POSTed. */
	registerDigestUnsubscribe(handler: (userId: string) => Promise<void>): () => void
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
	sudo: { config: true },
}) {
	private transport: Transporter | undefined
	private transactionalQueue!: MailQueue
	private queue!: MailQueue
	private digestQueue!: MailQueue
	private unsubscribeSecret: Promise<string | null> | null = null
	private digestUnsubscribe: ((userId: string) => Promise<void>) | null = null

	override async setup(): Promise<MailApi> {
		const onFailure = (kind: string) => (error: unknown, message: MailMessage) =>
			this.ctx.log.warn(`${kind} mail was not sent`, {
				error,
				to: maskEmail(message.to),
			})
		this.transactionalQueue = new MailQueue(() => this.sender(), onFailure('transactional'), 200)
		this.queue = new MailQueue(() => this.sender(), onFailure('notification'), 500)
		this.digestQueue = new MailQueue(() => this.sender(), onFailure('digest'), 200)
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
			const dropped = this.transactionalQueue.stop() + this.queue.stop() + this.digestQueue.stop()
			if (dropped > 0) this.ctx.log.warn('stopped with mail unsent', { dropped })
			await Promise.allSettled([
				this.transactionalQueue.idle(),
				this.queue.idle(),
				this.digestQueue.idle(),
			])
			this.transport?.close()
			this.transport = undefined
		})

		this.forum.registerNotificationChannel({
			id: MAIL_CHANNEL_ID,
			deliver: (notification) => this.deliver(notification),
		})
		this.forum.registerUiSlots({ id: MAIL_EXT_ID, slots: ['user.profile.tabs'] })
		this.registerActions(this.api)
		return {
			sendTest: (userId) => this.sendTest(userId),
			sendDigest: (message) => this.digestQueue.pushAsync(message),
			unsubscribeUrl: (userId, scope) => this.unsubscribeUrl(userId, scope),
			localeOf: async (userId) =>
				(await this.preferencesOf(userId)).locale ?? this.ctx.config.defaultLocale,
			registerDigestUnsubscribe: (handler) => {
				this.digestUnsubscribe = handler
				return () => {
					if (this.digestUnsubscribe === handler) this.digestUnsubscribe = null
				}
			},
		}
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
		api.registerExtAction({
			extId: MAIL_EXT_ID,
			action: 'unsubscribe-check',
			method: 'GET',
			login: false,
			input: UnsubscribeTokenInput,
			output: UnsubscribeCheckOutput,
			handle: async ({ input }) => {
				const verified = await this.verifyUnsubscribeToken(input.token)
				return Result.ok({ valid: verified !== null, scope: verified?.scope ?? null })
			},
		})
		api.registerExtAction({
			extId: MAIL_EXT_ID,
			action: 'unsubscribe',
			method: 'POST',
			login: false,
			input: UnsubscribeTokenInput,
			output: UnsubscribeDoneOutput,
			handle: ({ input }) => this.applyUnsubscribe(input.token),
		})
	}

	// ── Sending ─────────────────────────────────────────────────────────────────────────────

	/** Whether mail can go out: switched on, complete settings and a transport. */
	private available(): boolean {
		return this.transport !== undefined
	}

	/** Links in mail start at the forum's public address, set once in Pluxum Auth. */
	private site(locale?: MailLocale): MailSite {
		return mailSiteOf(this.forum, this.auth.publicOrigin(), locale)
	}

	private templatesFor(locale: MailLocale): MailTemplates {
		const defaults = defaultTemplatesFor(locale)
		const configured = this.ctx.config.templates[locale] as Partial<MailTemplates> | undefined
		const legacy =
			locale === 'en'
				? this.ctx.config.templatesEn
				: locale === 'zh-CN'
					? this.ctx.config.templatesZhCN
					: undefined
		const pick = (key: keyof MailTemplates): string => {
			const current = configured?.[key]
			if (current !== undefined && current !== '' && current !== defaults[key]) return current
			const old = legacy?.[key]
			if (old !== undefined && old !== '') return old
			return current ?? defaults[key]
		}
		return {
			notificationSubject: pick('notificationSubject'),
			notificationBody: pick('notificationBody'),
			viewLabel: pick('viewLabel'),
			footer: pick('footer'),
			settingsLabel: pick('settingsLabel'),
			unsubscribeLabel: pick('unsubscribeLabel'),
			testSubject: pick('testSubject'),
			testBody: pick('testBody'),
		}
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

	/** The key that signs unsubscribe links, made once; links wait for the same read or creation. */
	private loadUnsubscribeSecret(): Promise<string | null> {
		this.unsubscribeSecret ??= this.readOrCreateUnsubscribeSecret().catch((error: unknown) => {
			this.unsubscribeSecret = null
			this.ctx.log.warn('unsubscribe secret unavailable; omitting unsubscribe links', { error })
			return null
		})
		return this.unsubscribeSecret
	}

	private async readOrCreateUnsubscribeSecret(): Promise<string> {
		const existing = await this.ctx.secrets.get(UNSUBSCRIBE_SECRET_KEY)
		if (existing !== null) return existing
		const generated = randomBytes(32).toString('base64url')
		await this.ctx.secrets.set(UNSUBSCRIBE_SECRET_KEY, generated)
		return generated
	}

	private async signUnsubscribeToken(
		userId: string,
		scope: UnsubscribeScope,
	): Promise<string | null> {
		const secret = await this.loadUnsubscribeSecret()
		if (secret === null) return null
		const payload = `${scope}.${userId}`
		const sig = createHmac('sha256', secret).update(payload).digest('base64url')
		return `${payload}.${sig}`
	}

	private async verifyUnsubscribeToken(
		token: string,
	): Promise<Readonly<{ userId: string; scope: UnsubscribeScope }> | null> {
		const parts = token.split('.')
		if (parts.length !== 3) return null
		const [scope, userId, sig] = parts
		if ((scope !== 'mail' && scope !== 'digest') || !userId || !isEntityId(userId) || !sig) {
			return null
		}
		const secret = await this.loadUnsubscribeSecret()
		if (secret === null) return null
		const expected = createHmac('sha256', secret).update(`${scope}.${userId}`).digest()
		const actual = Buffer.from(sig, 'base64url')
		if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null
		return { userId, scope }
	}

	private async unsubscribeUrl(userId: string, scope: UnsubscribeScope): Promise<string | null> {
		const site = this.site()
		if (site.url === undefined) return null
		const token = await this.signUnsubscribeToken(userId, scope)
		if (token === null) return null
		return linkTo(site, `${UNSUBSCRIBE_PATH}?token=${encodeURIComponent(token)}`) ?? null
	}

	private async applyUnsubscribe(
		token: string,
	): Promise<ForumResult<z.infer<typeof UnsubscribeDoneOutput>>> {
		const verified = await this.verifyUnsubscribeToken(token)
		if (verified === null) return Result.err(failure('invalid', 'request.invalid'))
		if (verified.scope === 'mail') {
			await this.ctx.db
				.insert(mailPreferences)
				.values({ userId: verified.userId, enabled: false, locale: null, updatedAt: new Date() })
				.onConflictDoUpdate({
					target: mailPreferences.userId,
					set: { enabled: false, updatedAt: new Date() },
				})
		} else if (this.digestUnsubscribe !== null) {
			await this.digestUnsubscribe(verified.userId)
		} else {
			return Result.err(failure('unavailable', 'request.invalid'))
		}
		return Result.ok({ ok: true, scope: verified.scope })
	}

	private async deliver(notification: ForumNotification): Promise<void> {
		if (!this.available()) return
		const [contact, preferences, unsubscribeUrl] = await Promise.all([
			this.forum.contactEmail(notification.recipientId),
			this.preferencesOf(notification.recipientId),
			this.unsubscribeUrl(notification.recipientId, 'mail'),
		])
		const email = contact === null ? null : normalizeEmail(contact)
		if (email === null || !preferences.enabled) return
		const locale = preferences.locale ?? this.ctx.config.defaultLocale
		const message = notificationMail(
			email,
			notification,
			this.site(locale),
			locale,
			this.templatesFor(locale),
			unsubscribeUrl ?? undefined,
		)
		if (!this.queue.push(message)) {
			throw new Error('The mail queue is full')
		}
	}

	/**
	 * Queues one plain-text mail that is not a notification (password reset and the like). It
	 * goes out on the dedicated priority queue, whatever the recipient's notification preference
	 * says. False when mail is off, the address is invalid or the queue is full.
	 */
	private sendTransactional(
		input: Readonly<{ to: string; subject: string; text: string }>,
	): boolean {
		if (!this.available()) return false
		const to = normalizeEmail(input.to)
		if (to === null) return false
		const site = this.site()
		const html = layout(site, this.ctx.config.defaultLocale, textPanel(site, input.text))
		return this.transactionalQueue.push({ to, subject: input.subject, text: input.text, html })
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
		const locale = preferences.locale ?? this.ctx.config.defaultLocale
		const site = this.site(locale)
		const templates = this.templatesFor(locale)
		const defaults = defaultTemplatesFor(locale)
		const subject = renderTemplate(templates.testSubject || defaults.testSubject, {
			siteName: site.name,
		})
		const text = renderTemplate(templates.testBody || defaults.testBody, { siteName: site.name })
		await send({
			to,
			subject,
			text,
			html: layout(site, locale, textPanel(site, text)),
		})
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

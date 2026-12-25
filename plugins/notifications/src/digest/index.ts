import type { ForumApiService, ForumAuthService, ForumApi, ForumResult } from '@pluxum/core'
import { DEFAULT_LOCALE, failure, type Principal } from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { mailSiteOf } from '../mail/compose.ts'
import type { MailApi } from '../mail/index.ts'
import { migrationsDir } from '../migrations.ts'
import { digestState, digestTables } from './database.ts'
import { digestMail } from './mail.ts'
import { buildRecap, isWorthShowing, type Recap } from './recap.ts'
import {
	CARD_LIFETIME_MS,
	DAY_MS,
	HOUR_MS,
	hourIn,
	isTimeZone,
	mailDueSince,
	opensCard,
	SPAN_MAX_MS,
} from './schedule.ts'

type _EnsureServices = [ForumApi, ForumApiService, ForumAuthService, MailApi]

export { digestSchema, digestState, digestTables, type DigestTables } from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const DIGEST_MIGRATIONS_DIR = migrationsDir('digest')

export const DIGEST_EXT_ID = 'forum-digest'

/** Threads per section, and the length of the line quoted from each. */
const CARD = { limit: 3, excerptChars: 80 }
const MAIL = { limit: 5, excerptChars: 140 }
/** Without news in the member's own threads, a card or a mail needs this many highlights. */
const CARD_MIN_HIGHLIGHTS = 2
const MAIL_MIN_HIGHLIGHTS = 3
/** Digests put together at the same time: each reads the forum as its member sees it. */
const MAIL_BATCH = 5

export const ForumDigestConfig = z.object({
	awayThresholdHours: z.number().int().min(1).max(720).default(72).meta({
		title: '触发回顾的离开小时数',
		description: '离开超过该时长且有值得看的内容时，首页展示「你离开期间」',
	}),
	recapCooldownDays: z.number().int().min(0).max(90).default(7).meta({
		title: '两次回顾的最短间隔天数',
		description: '间隔内再次回来不展示',
	}),
	weeklyEnabled: z
		.boolean()
		.default(true)
		.meta({ title: '开启摘要邮件', 'x-ui': { widget: 'switch' } }),
	emailAwayDays: z.number().int().min(1).max(90).default(7).meta({
		title: '发送摘要邮件的离开天数',
		description: '一直未回来时间隔逐次翻倍，连发 3 封后停止',
	}),
	emailHour: z.number().int().min(0).max(23).default(9).meta({
		title: '摘要邮件发送时刻',
		description: '0 至 23 点',
	}),
	emailTimeZone: z
		.string()
		.refine(isTimeZone, '时区名称无效')
		.default('Asia/Shanghai')
		.meta({ title: '摘要邮件时区', 'x-ui': { placeholder: 'Asia/Shanghai' } }),
})
export type ForumDigestConfig = z.infer<typeof ForumDigestConfig>

export type DigestApi = Readonly<{
	/** Mails a digest to every member who is due one (see `mailDueSince`) and has missed enough. */
	sendDigests(nowMs?: number): Promise<Readonly<{ sent: number; skipped: number }>>
}>

declare module '@pluxum/sdk' {
	interface Services {
		digest: DigestApi
	}
}

const RecapItemDto = z.object({
	threadId: z.string(),
	threadRef: z.string(),
	title: z.string(),
	category: z.object({ slug: z.string(), name: z.string() }),
	started: z.boolean(),
	newReplies: z.number().int(),
	directReplies: z.number().int(),
	people: z.number().int(),
	firstFloor: z.number().int(),
	speaker: z.object({
		id: z.string(),
		handle: z.string(),
		displayName: z.string(),
		ext: z.record(z.string(), z.unknown()).optional(),
	}),
	excerpt: z.string(),
})

export const RecapOutput = z.object({
	/** The span the card covers; null while there is no card. */
	awaySince: z.string().nullable(),
	returnedAt: z.string().nullable(),
	involved: z.array(RecapItemDto),
	highlights: z.array(RecapItemDto),
})
type RecapOutput = z.infer<typeof RecapOutput>

const NO_RECAP: RecapOutput = { awaySince: null, returnedAt: null, involved: [], highlights: [] }

const PreferencesDto = z.object({
	weeklyEnabled: z.boolean(),
	mailAvailable: z.boolean(),
})

const TouchOutput = z.object({
	/** Whether this visit opened a recap card. */
	opened: z.boolean(),
})
const EmptyInput = z.object({})
const DismissOutput = z.object({ dismissed: z.boolean() })
const SetPreferencesInput = z.object({ weeklyEnabled: z.boolean() })

/**
 * The "while you were away" card on the home page and the digest mail (`「你离开期间」`). Both show
 * what others wrote during the member's absence, ranked for that member (`rank.ts`); `schedule.ts`
 * decides when either appears. The mail is for people who stay away, so whoever still visits never
 * gets one.
 */
export class ForumDigestPlugin extends definePlugin({
	id: 'digest',
	inject: ['forum', 'api', 'auth'],
	optional: ['mail'],
	provides: 'digest',
	config: ForumDigestConfig,
	database: digestTables,
}) {
	private sending: Promise<Readonly<{ sent: number; skipped: number }>> | null = null

	override async setup(): Promise<DigestApi> {
		const mail = this.mail
		if (mail !== undefined) {
			const dispose = mail.registerDigestUnsubscribe(async (userId) => {
				await this.ctx.db
					.insert(digestState)
					.values({ userId, weeklyEnabled: false })
					.onConflictDoUpdate({
						target: digestState.userId,
						set: { weeklyEnabled: false },
					})
			})
			this.ctx.onDispose(dispose)
		}
		this.forum.registerUserRemoval({
			id: `${DIGEST_EXT_ID}.removal`,
			remove: async ({ userId }) => {
				await this.ctx.db.delete(digestState).where(eq(digestState.userId, userId))
			},
		})
		this.forum.registerUiSlots({
			id: DIGEST_EXT_ID,
			slots: ['shell.notice', 'home.banner', 'user.profile.tabs'],
		})
		this.api.registerExtAction({
			extId: DIGEST_EXT_ID,
			action: 'touch',
			method: 'POST',
			login: true,
			input: EmptyInput,
			output: TouchOutput,
			handle: ({ principal }) => this.touch(principal),
		})
		this.api.registerExtAction({
			extId: DIGEST_EXT_ID,
			action: 'recap',
			method: 'GET',
			login: true,
			input: EmptyInput,
			output: RecapOutput,
			handle: ({ principal }) => this.recap(principal),
		})
		this.api.registerExtAction({
			extId: DIGEST_EXT_ID,
			action: 'dismiss',
			method: 'POST',
			login: true,
			input: EmptyInput,
			output: DismissOutput,
			handle: ({ principal }) => this.dismiss(principal),
		})
		this.api.registerExtAction({
			extId: DIGEST_EXT_ID,
			action: 'preferences',
			method: 'GET',
			login: true,
			input: EmptyInput,
			output: PreferencesDto,
			handle: ({ principal }) => this.getPreferences(principal),
		})
		this.api.registerExtAction({
			extId: DIGEST_EXT_ID,
			action: 'set-preferences',
			method: 'POST',
			login: true,
			input: SetPreferencesInput,
			output: PreferencesDto,
			handle: ({ principal, input }) => this.setPreferences(principal, input.weeklyEnabled),
		})

		await this.ctx.jobs.every('1h', 'weekly-digest', async () => {
			const { emailHour, emailTimeZone } = this.ctx.config
			if (hourIn(emailTimeZone, Date.now()) === emailHour) await this.sendDigests()
		})

		return {
			sendDigests: (nowMs) => this.sendDigests(nowMs),
		}
	}

	/**
	 * Records that the member is here. When they were away long enough, and enough happened that they
	 * have not read, it opens a card over their absence.
	 */
	async touch(principal: Principal): Promise<ForumResult<z.infer<typeof TouchOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const now = Date.now()
		const seen = { lastSeenAt: new Date(now), unansweredEmails: 0 }
		const { awayThresholdHours, recapCooldownDays } = this.ctx.config
		// One tab at a time: only the first to report a return sees the absence.
		const awaySince = await this.ctx.db.transaction(async (tx) => {
			await tx.insert(digestState).values({ userId }).onConflictDoNothing()
			const [state] = await tx
				.select()
				.from(digestState)
				.where(eq(digestState.userId, userId))
				.for('update')
			await tx.update(digestState).set(seen).where(eq(digestState.userId, userId))
			const opens =
				state !== undefined &&
				opensCard(
					state,
					{ awayMs: awayThresholdHours * HOUR_MS, cooldownMs: recapCooldownDays * DAY_MS },
					now,
				)
			return opens ? state.lastSeenAt : null
		})
		if (awaySince === null) return Result.ok({ opened: false })
		const returnedAt = new Date(now)
		const recap = await this.cardOver(principal, awaySince, returnedAt)
		if (!isWorthShowing(recap, CARD_MIN_HIGHLIGHTS)) return Result.ok({ opened: false })
		await this.ctx.db
			.update(digestState)
			.set({ awaySince, returnedAt, lastRecapAt: returnedAt })
			.where(eq(digestState.userId, userId))
		return Result.ok({ opened: true })
	}

	private cardOver(principal: Principal, awaySince: Date, until: Date): Promise<Recap> {
		const since = new Date(Math.max(awaySince.getTime(), until.getTime() - SPAN_MAX_MS))
		return buildRecap(this.forum, principal, { since, until }, CARD)
	}

	/** The open card, less what the member has read since; empty once it is read, closed or a day old. */
	async recap(principal: Principal): Promise<ForumResult<RecapOutput>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const [row] = await this.ctx.db.select().from(digestState).where(eq(digestState.userId, userId))
		const since = row?.awaySince ?? null
		const until = row?.returnedAt ?? null
		if (since === null || until === null || Date.now() - until.getTime() > CARD_LIFETIME_MS) {
			return Result.ok(NO_RECAP)
		}
		const recap = await this.cardOver(principal, since, until)
		if (recap.involved.length + recap.highlights.length === 0) return Result.ok(NO_RECAP)
		return Result.ok({
			awaySince: since.toISOString(),
			returnedAt: until.toISOString(),
			...recap,
		})
	}

	async dismiss(principal: Principal): Promise<ForumResult<z.infer<typeof DismissOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		await this.ctx.db
			.update(digestState)
			.set({ awaySince: null, returnedAt: null })
			.where(eq(digestState.userId, userId))
		return Result.ok({ dismissed: true })
	}

	async getPreferences(principal: Principal): Promise<ForumResult<z.infer<typeof PreferencesDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const [row] = await this.ctx.db.select().from(digestState).where(eq(digestState.userId, userId))
		return Result.ok({
			weeklyEnabled: row?.weeklyEnabled ?? true,
			mailAvailable: this.ctx.config.weeklyEnabled && Boolean(this.auth.mailer()?.canSend()),
		})
	}

	async setPreferences(
		principal: Principal,
		weeklyEnabled: boolean,
	): Promise<ForumResult<z.infer<typeof PreferencesDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		await this.ctx.db.insert(digestState).values({ userId, weeklyEnabled }).onConflictDoUpdate({
			target: digestState.userId,
			set: { weeklyEnabled },
		})
		return Result.ok({
			weeklyEnabled,
			mailAvailable: this.ctx.config.weeklyEnabled && Boolean(this.auth.mailer()?.canSend()),
		})
	}

	/** One run at a time: the hourly job and the admin's button must not mail someone twice. */
	sendDigests(nowMs = Date.now()): Promise<Readonly<{ sent: number; skipped: number }>> {
		this.sending ??= this.mailDueMembers(nowMs).finally(() => {
			this.sending = null
		})
		return this.sending
	}

	private async mailDueMembers(
		nowMs: number,
	): Promise<Readonly<{ sent: number; skipped: number }>> {
		if (!this.ctx.config.weeklyEnabled || this.auth.mailer()?.canSend() !== true) {
			return { sent: 0, skipped: 0 }
		}
		const [users, states] = await Promise.all([
			this.forum.listEmailableUsers(),
			this.ctx.db.select().from(digestState),
		])
		const stateByUser = new Map(states.map((state) => [state.userId, state]))
		const awayMs = this.ctx.config.emailAwayDays * DAY_MS
		const due = users.flatMap((user) => {
			const state = stateByUser.get(user.id)
			if (state?.weeklyEnabled === false) return []
			const since = mailDueSince(
				{
					lastSeenAt: state?.lastSeenAt ?? user.createdAt,
					lastEmailedAt: state?.lastEmailedAt,
					unansweredEmails: state?.unansweredEmails ?? 0,
				},
				awayMs,
				nowMs,
			)
			return since === null ? [] : [{ userId: user.id, to: user.email, since }]
		})

		let sent = 0
		for (let offset = 0; offset < due.length; offset += MAIL_BATCH) {
			// oxlint-disable-next-line no-await-in-loop -- intentional batching to spare the database and SMTP.
			const results = await Promise.all(
				due.slice(offset, offset + MAIL_BATCH).map(async (member) => {
					try {
						return await this.mailDigest(member, nowMs)
					} catch (error) {
						this.ctx.log.error('digest mail failed', { error, userId: member.userId })
						return false
					}
				}),
			)
			sent += results.filter(Boolean).length
		}
		return { sent, skipped: users.length - sent }
	}

	/** Mails one member what they missed; false when that is too little, or the mail was refused. */
	private async mailDigest(
		member: Readonly<{ userId: string; to: string; since: Date }>,
		nowMs: number,
	): Promise<boolean> {
		const { userId, to, since } = member
		const principal = await this.forum.principalOf(userId)
		const recap = await buildRecap(this.forum, principal, { since, until: new Date(nowMs) }, MAIL)
		if (!isWorthShowing(recap, MAIL_MIN_HIGHLIGHTS)) return false
		const mail = this.mail
		const locale = mail ? await mail.localeOf(userId) : DEFAULT_LOCALE
		const message = digestMail({
			to,
			userId,
			recap,
			since,
			awayDays: this.ctx.config.emailAwayDays,
			site: mailSiteOf(this.forum, this.auth.publicOrigin(), locale),
			locale,
			timeZone: this.ctx.config.emailTimeZone,
			unsubscribeUrl: mail ? await mail.unsubscribeUrl(userId, 'digest') : null,
		})
		const accepted = mail
			? await mail.sendDigest(message)
			: this.auth.mailer()?.sendTransactional({
					to,
					subject: message.subject,
					text: message.text,
				}) === true
		if (!accepted) return false
		// Recorded at once, so a run cut short does not mail the same people again. If the member
		// returned while SMTP was in flight (`last_seen_at > lastEmailedAt`), leave their fresh
		// return state untouched.
		const lastEmailedAt = new Date(nowMs)
		await this.ctx.db
			.insert(digestState)
			.values({ userId, lastEmailedAt, unansweredEmails: 1 })
			.onConflictDoUpdate({
				target: digestState.userId,
				set: { lastEmailedAt, unansweredEmails: sql`${digestState.unansweredEmails} + 1` },
				setWhere: sql`${digestState.lastSeenAt} IS NULL OR ${digestState.lastSeenAt} <= ${lastEmailedAt}`,
			})
		return true
	}
}

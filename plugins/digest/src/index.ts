import { failure, GUEST, isEntityId, type Principal } from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth } from '@pluxum/auth'
import { ForumCorePlugin, type ForumResult } from '@pluxum/core'
import { ForumReactionsPlugin } from '@pluxum/reactions'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import { count, eq } from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import * as v from 'valibot'
import * as f from 'valibot-form'
import { DigestDatabase, digestState } from './database'
import { DigestWorkbench, type DigestStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

export const DIGEST_EXT_ID = 'forum-digest'
const HOUR_MS = 3_600_000
const WEEK_MS = 7 * 86_400_000

export const ForumDigestConfig = v.object({
	awayThresholdHours: v.optional(
		v.pipe(
			v.number(),
			v.integer(),
			v.minValue(1),
			v.maxValue(720),
			f.formMeta({
				title: '触发回顾的离开小时数',
				description: '离线超过这么久再回来时，首页展示「你离开期间」摘要卡片',
			}),
		),
		24,
	),
	weeklyEnabled: v.optional(v.pipe(v.boolean(), f.formMeta({ title: '开启每周邮件摘要' })), true),
})
export type ForumDigestConfig = v.InferOutput<typeof ForumDigestConfig>

const RecapThreadDto = Type.Object({
	threadId: Type.String(),
	threadRef: Type.String(),
	title: Type.String(),
	categorySlug: Type.String(),
	replyCount: Type.Integer(),
	highlightScore: Type.Optional(Type.Integer()),
})

const RepliedThreadDto = Type.Object({
	threadId: Type.String(),
	threadRef: Type.String(),
	title: Type.String(),
	categorySlug: Type.String(),
	newReplies: Type.Integer(),
})

export const RecapOutput = Type.Object({
	show: Type.Boolean(),
	awaySince: Type.Union([Type.String(), Type.Null()]),
	repliedThreads: Type.Array(RepliedThreadDto),
	hotThreads: Type.Array(RecapThreadDto),
})

const PreferencesDto = Type.Object({
	weeklyEnabled: Type.Boolean(),
	mailAvailable: Type.Boolean(),
})

const TouchInput = Type.Object({
	nowIso: Type.Optional(Type.String({ maxLength: 64 })),
})
const TouchOutput = Type.Object({
	awaySince: Type.Union([Type.String(), Type.Null()]),
})
const RecapInput = Type.Object({
	since: Type.Optional(Type.String({ maxLength: 64 })),
})
const EmptyInput = Type.Object({})
const DismissOutput = Type.Object({ dismissed: Type.Boolean() })
const SetPreferencesInput = Type.Object({ weeklyEnabled: Type.Boolean() })

/**
 * "While you were away" home recap card and weekly email digest (`「你离开期间」`).
 * Tracks member last-seen watermarks, summarizes missed replies & hot threads within visible
 * categories, and sends weekly mail via `ForumAuth.mailer()`.
 */
@Plugin({ displayName: 'Pluxum Digest', startTimeoutMs: 30_000 })
export class ForumDigestPlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof DigestDatabase>
	private readonly config = this.configs.use(ForumDigestConfig)

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
		private readonly auth: ForumAuth,
		private readonly reactions: ForumReactionsPlugin,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(DigestDatabase)

		this.ctx.effects.defer(
			this.core.registerUserRemoval({
				id: `${DIGEST_EXT_ID}.removal`,
				remove: async ({ userId }) => {
					await this.database.transaction((tx) =>
						tx.delete(digestState).where(eq(digestState.userId, userId)),
					)
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: DIGEST_EXT_ID,
				slots: ['home.banner', 'user.profile.tabs'],
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: DIGEST_EXT_ID,
				action: 'touch',
				method: 'POST',
				login: true,
				input: TouchInput,
				output: TouchOutput,
				handle: ({ principal, input }) => this.touch(principal, input.nowIso),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: DIGEST_EXT_ID,
				action: 'recap',
				method: 'GET',
				login: true,
				input: RecapInput,
				output: RecapOutput,
				handle: ({ principal, input }) => this.recap(principal, input.since),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: DIGEST_EXT_ID,
				action: 'dismiss',
				method: 'POST',
				login: true,
				input: EmptyInput,
				output: DismissOutput,
				handle: ({ principal }) => this.dismiss(principal),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: DIGEST_EXT_ID,
				action: 'preferences',
				method: 'GET',
				login: true,
				input: EmptyInput,
				output: PreferencesDto,
				handle: ({ principal }) => this.getPreferences(principal),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: DIGEST_EXT_ID,
				action: 'set-preferences',
				method: 'POST',
				login: true,
				input: SetPreferencesInput,
				output: PreferencesDto,
				handle: ({ principal, input }) => this.setPreferences(principal, input.weeklyEnabled),
			}),
		)

		const timer = setInterval(() => {
			void this.runWeeklyDigest().catch((error: unknown) => {
				this.ctx.logger.error('weekly digest run failed', { error })
			})
		}, HOUR_MS)
		this.ctx.effects.defer(() => clearInterval(timer))

		this.ctx.service(WorkbenchRef)?.publish(DigestWorkbench, {
			digest: () => ({
				load: async () => ({ status: await this.workbenchStatus() }),
				actions: {
					sendWeekly: async () => {
						const res = await this.runWeeklyDigest()
						return { ok: true, message: `已投递 ${res.sent} 封，跳过 ${res.skipped} 人` }
					},
				},
			}),
		})
	}

	private async workbenchStatus(): Promise<DigestStatus> {
		const [[tracked], [subscribed]] = await this.database.read((db) =>
			Promise.all([
				db.select({ value: count() }).from(digestState),
				db.select({ value: count() }).from(digestState).where(eq(digestState.weeklyEnabled, true)),
			]),
		)
		return {
			trackedUsers: tracked?.value ?? 0,
			weeklySubscribed: subscribed?.value ?? 0,
		}
	}

	async touch(
		principal: Principal,
		nowIso?: string,
	): Promise<ForumResult<Static<typeof TouchOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const parsedNow = nowIso ? new Date(nowIso) : new Date()
		const now = Number.isNaN(parsedNow.getTime()) ? new Date() : parsedNow
		const thresholdMs = this.config.awayThresholdHours * HOUR_MS

		const awaySince = await this.database.transaction(async (tx) => {
			const [current] = await tx.select().from(digestState).where(eq(digestState.userId, userId))
			if (!current) {
				await tx.insert(digestState).values({ userId, lastSeenAt: now })
				return null
			}
			let nextAway = current.awaySince
			if (now.getTime() - current.lastSeenAt.getTime() >= thresholdMs) {
				nextAway = current.lastSeenAt
			}
			await tx
				.update(digestState)
				.set({ lastSeenAt: now, awaySince: nextAway })
				.where(eq(digestState.userId, userId))
			return nextAway
		})

		return Result.ok({ awaySince: awaySince ? awaySince.toISOString() : null })
	}

	async recap(
		principal: Principal,
		sinceOverride?: string,
	): Promise<ForumResult<Static<typeof RecapOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		let sinceIso: string | null = sinceOverride ?? null
		if (sinceIso === null) {
			const [row] = await this.database.read((db) =>
				db.select().from(digestState).where(eq(digestState.userId, userId)),
			)
			sinceIso = row?.awaySince ? row.awaySince.toISOString() : null
		}
		if (sinceIso === null) {
			return Result.ok({ show: false, awaySince: null, repliedThreads: [], hotThreads: [] })
		}

		const activity = await this.core.recentActivityForUser(principal, sinceIso, 5)
		const hotOpeningIds = activity.hotThreads
			.map((t) => t.opening?.id)
			.filter((id): id is string => typeof id === 'string' && isEntityId(id))
		const topReacted =
			hotOpeningIds.length > 0 ? await this.reactions.topReactedPosts(hotOpeningIds, 5) : []
		const scoreByPost = new Map(topReacted.map((entry) => [entry.postId, entry.score]))

		return Result.ok({
			show: activity.repliedThreads.length > 0 || activity.hotThreads.length > 0,
			awaySince: sinceIso,
			repliedThreads: activity.repliedThreads,
			hotThreads: activity.hotThreads.map((t) => ({
				threadId: t.id,
				threadRef: t.ref,
				title: t.title,
				categorySlug: t.category.slug,
				replyCount: t.replyCount,
				highlightScore: t.opening ? scoreByPost.get(t.opening.id) : undefined,
			})),
		})
	}

	async dismiss(principal: Principal): Promise<ForumResult<Static<typeof DismissOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const now = new Date()
		await this.database.transaction((tx) =>
			tx
				.insert(digestState)
				.values({ userId, lastSeenAt: now, awaySince: null, dismissedAt: now })
				.onConflictDoUpdate({
					target: digestState.userId,
					set: { awaySince: null, dismissedAt: now },
				}),
		)
		return Result.ok({ dismissed: true })
	}

	async getPreferences(principal: Principal): Promise<ForumResult<Static<typeof PreferencesDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const [row] = await this.database.read((db) =>
			db.select().from(digestState).where(eq(digestState.userId, userId)),
		)
		return Result.ok({
			weeklyEnabled: row?.weeklyEnabled ?? true,
			mailAvailable: this.config.weeklyEnabled && Boolean(this.auth.mailer()?.canSend()),
		})
	}

	async setPreferences(
		principal: Principal,
		weeklyEnabled: boolean,
	): Promise<ForumResult<Static<typeof PreferencesDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		await this.database.transaction((tx) =>
			tx.insert(digestState).values({ userId, weeklyEnabled }).onConflictDoUpdate({
				target: digestState.userId,
				set: { weeklyEnabled },
			}),
		)
		return Result.ok({
			weeklyEnabled,
			mailAvailable: this.config.weeklyEnabled && Boolean(this.auth.mailer()?.canSend()),
		})
	}

	/** Sends weekly email digest to opted-in members who haven't been emailed in the last 7 days. */
	async runWeeklyDigest(nowMs = Date.now()): Promise<Readonly<{ sent: number; skipped: number }>> {
		if (!this.config.weeklyEnabled) return { sent: 0, skipped: 0 }
		const mailer = this.auth.mailer()
		if (!mailer || !mailer.canSend()) return { sent: 0, skipped: 0 }

		const [users, states, recent] = await Promise.all([
			this.core.listEmailableUsers(),
			this.database.read((db) => db.select().from(digestState)),
			this.core.listRecentThreads(GUEST, { page: 1, pageSize: 5 }, { sort: 'hot' }),
		])
		if (recent.items.length === 0) return { sent: 0, skipped: users.length }

		const stateByUser = new Map(states.map((s) => [s.userId, s]))
		const site = this.core.site().name
		const origin = this.auth.publicOrigin() ?? ''
		const lines = recent.items.map(
			(t, i) =>
				`${i + 1}. ${t.title || '动态'}（${t.replyCount} 回复）${origin ? ` ${origin}/t/${t.ref}` : ''}`,
		)
		const textBody = [
			`${site} 本周热门讨论摘要：`,
			'',
			...lines,
			'',
			'可在个人资料页调整订阅偏好。',
		].join('\n')

		let sent = 0
		let skipped = 0
		const sentIds: string[] = []
		for (const user of users) {
			const state = stateByUser.get(user.id)
			if (state && !state.weeklyEnabled) {
				skipped += 1
				continue
			}
			if (state?.lastEmailedAt && nowMs - state.lastEmailedAt.getTime() < WEEK_MS) {
				skipped += 1
				continue
			}
			const ok = mailer.sendTransactional({
				to: user.email,
				subject: `${site} 本周社区摘要`,
				text: textBody,
			})
			if (ok) {
				sent += 1
				sentIds.push(user.id)
			} else {
				skipped += 1
			}
		}

		if (sentIds.length > 0) {
			const emailedAt = new Date(nowMs)
			await this.database.transaction((tx) =>
				Promise.all(
					sentIds.map((userId) =>
						tx
							.insert(digestState)
							.values({ userId, lastEmailedAt: emailedAt })
							.onConflictDoUpdate({
								target: digestState.userId,
								set: { lastEmailedAt: emailedAt },
							}),
					),
				),
			)
		}

		return { sent, skipped }
	}
}

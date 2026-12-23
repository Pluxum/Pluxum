import type { ForumApiService, ForumAuthService, ForumApi, ForumResult } from '@pluxum/core'
import { escapeHtml, failure, GUEST, isEntityId, type Principal } from '@pluxum/domain'
import type { PostsApi } from '@pluxum/posts'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { MailApi } from '../mail/index.ts'
import { migrationsDir } from '../migrations.ts'
import { digestState, digestTables } from './database.ts'

type _EnsureServices = [ForumApi, ForumApiService, ForumAuthService, PostsApi, MailApi]

export { digestSchema, digestState, digestTables, type DigestTables } from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const DIGEST_MIGRATIONS_DIR = migrationsDir('digest')

export const DIGEST_EXT_ID = 'forum-digest'
const HOUR_MS = 3_600_000
const WEEK_MS = 7 * 86_400_000

export const ForumDigestConfig = z.object({
	awayThresholdHours: z.number().int().min(1).max(720).default(24).meta({
		title: '触发回顾的离开小时数',
		description: '超过后首页展示「离开期间」卡片',
	}),
	weeklyEnabled: z
		.boolean()
		.default(true)
		.meta({ title: '开启每周邮件摘要', 'x-ui': { widget: 'switch' } }),
})
export type ForumDigestConfig = z.infer<typeof ForumDigestConfig>

export type DigestApi = Readonly<{
	/** Sends weekly email digest to opted-in members who haven't been emailed in the last 7 days. */
	runWeeklyDigest(nowMs?: number): Promise<Readonly<{ sent: number; skipped: number }>>
}>

declare module '@pluxum/sdk' {
	interface Services {
		digest: DigestApi
	}
}

const RecapThreadDto = z.object({
	threadId: z.string(),
	threadRef: z.string(),
	title: z.string(),
	categorySlug: z.string(),
	replyCount: z.number().int(),
	highlightScore: z.number().int().optional(),
})

const RepliedThreadDto = z.object({
	threadId: z.string(),
	threadRef: z.string(),
	title: z.string(),
	categorySlug: z.string(),
	newReplies: z.number().int(),
})

export const RecapOutput = z.object({
	show: z.boolean(),
	awaySince: z.string().nullable(),
	repliedThreads: z.array(RepliedThreadDto),
	hotThreads: z.array(RecapThreadDto),
})

const PreferencesDto = z.object({
	weeklyEnabled: z.boolean(),
	mailAvailable: z.boolean(),
})

const TouchInput = z.object({
	nowIso: z.string().max(64).optional(),
})
const TouchOutput = z.object({
	awaySince: z.string().nullable(),
})
const RecapInput = z.object({
	since: z.string().max(64).optional(),
})
const EmptyInput = z.object({})
const DismissOutput = z.object({ dismissed: z.boolean() })
const SetPreferencesInput = z.object({ weeklyEnabled: z.boolean() })

/**
 * "While you were away" home recap card and weekly email digest (`「你离开期间」`).
 * Tracks member last-seen watermarks, summarizes missed replies & hot threads within visible
 * categories, and sends weekly mail via `auth.mailer()`.
 */
export class ForumDigestPlugin extends definePlugin({
	id: 'digest',
	inject: ['forum', 'api', 'auth', 'posts'],
	optional: ['mail'],
	provides: 'digest',
	config: ForumDigestConfig,
	database: digestTables,
}) {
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
			slots: ['home.banner', 'user.profile.tabs'],
		})
		this.api.registerExtAction({
			extId: DIGEST_EXT_ID,
			action: 'touch',
			method: 'POST',
			login: true,
			input: TouchInput,
			output: TouchOutput,
			handle: ({ principal, input }) => this.touch(principal, input.nowIso),
		})
		this.api.registerExtAction({
			extId: DIGEST_EXT_ID,
			action: 'recap',
			method: 'GET',
			login: true,
			input: RecapInput,
			output: RecapOutput,
			handle: ({ principal, input }) => this.recap(principal, input.since),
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
			await this.runWeeklyDigest()
		})

		return {
			runWeeklyDigest: (nowMs) => this.runWeeklyDigest(nowMs),
		}
	}

	async touch(
		principal: Principal,
		nowIso?: string,
	): Promise<ForumResult<z.infer<typeof TouchOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const parsedNow = nowIso ? new Date(nowIso) : new Date()
		const now = Number.isNaN(parsedNow.getTime()) ? new Date() : parsedNow
		const thresholdMs = this.ctx.config.awayThresholdHours * HOUR_MS

		const awaySince = await this.ctx.db.transaction(async (tx) => {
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
	): Promise<ForumResult<z.infer<typeof RecapOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		let sinceIso: string | null = sinceOverride ?? null
		if (sinceIso === null) {
			const [row] = await this.ctx.db
				.select()
				.from(digestState)
				.where(eq(digestState.userId, userId))
			sinceIso = row?.awaySince ? row.awaySince.toISOString() : null
		}
		if (sinceIso === null) {
			return Result.ok({ show: false, awaySince: null, repliedThreads: [], hotThreads: [] })
		}

		const activity = await this.forum.recentActivityForUser(principal, sinceIso, 5)
		const hotOpeningIds = activity.hotThreads
			.map((t) => t.opening?.id)
			.filter((id): id is string => typeof id === 'string' && isEntityId(id))
		const topReacted =
			hotOpeningIds.length > 0 ? await this.posts.topReactedPosts(hotOpeningIds, 5) : []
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

	async dismiss(principal: Principal): Promise<ForumResult<z.infer<typeof DismissOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const now = new Date()
		await this.ctx.db
			.insert(digestState)
			.values({ userId, lastSeenAt: now, awaySince: null, dismissedAt: now })
			.onConflictDoUpdate({
				target: digestState.userId,
				set: { awaySince: null, dismissedAt: now },
			})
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

	/** Sends weekly email digest in batches to opted-in members who haven't been emailed in the last 7 days. */
	async runWeeklyDigest(nowMs = Date.now()): Promise<Readonly<{ sent: number; skipped: number }>> {
		if (!this.ctx.config.weeklyEnabled) return { sent: 0, skipped: 0 }
		const mailer = this.auth.mailer()
		const mail = this.mail
		if (!mailer || !mailer.canSend()) return { sent: 0, skipped: 0 }

		const [users, states, recent] = await Promise.all([
			this.forum.listEmailableUsers(),
			this.ctx.db.select().from(digestState),
			this.forum.listRecentThreads(GUEST, { page: 1, pageSize: 5 }, { sort: 'hot' }),
		])
		if (recent.items.length === 0) return { sent: 0, skipped: users.length }

		const stateByUser = new Map(states.map((s) => [s.userId, s]))
		const site = this.forum.site().name
		const origin = this.auth.publicOrigin() ?? ''

		const buildDigest = (locale: 'zh-CN' | 'en', unsubUrl: string | null) => {
			const isEn = locale === 'en'
			const lines = recent.items.map((t, i) => {
				const title = t.title || (isEn ? 'Post' : '动态')
				const url = origin ? ` ${origin}/t/${t.ref}` : ''
				return isEn
					? `${i + 1}. ${title} (${t.replyCount} replies)${url}`
					: `${i + 1}. ${title}（${t.replyCount} 回复）${url}`
			})
			const footer = unsubUrl
				? isEn
					? `Unsubscribe: ${unsubUrl}`
					: `退订每周摘要：${unsubUrl}`
				: isEn
					? 'Adjust digest preferences on your profile page.'
					: '可在个人资料页调整订阅偏好。'
			const text = [
				isEn ? `${site} weekly highlights:` : `${site} 本周热门讨论摘要：`,
				'',
				...lines,
				'',
				footer,
			].join('\n')
			const subject = isEn ? `${site} weekly digest` : `${site} 本周社区摘要`
			const html = `<pre style="font-family:inherit;white-space:pre-wrap">${escapeHtml(text)}</pre>`
			const headers = unsubUrl
				? {
						'List-Unsubscribe': `<${unsubUrl}>`,
						'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
					}
				: undefined
			return { subject, text, html, headers }
		}

		let sent = 0
		let skipped = 0
		const sentIds: string[] = []
		const BATCH_SIZE = 20

		const candidates = users.filter((user) => {
			const state = stateByUser.get(user.id)
			if (state && !state.weeklyEnabled) {
				skipped += 1
				return false
			}
			if (state?.lastEmailedAt && nowMs - state.lastEmailedAt.getTime() < WEEK_MS) {
				skipped += 1
				return false
			}
			return true
		})

		for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
			const batch = candidates.slice(offset, offset + BATCH_SIZE)
			// oxlint-disable-next-line no-await-in-loop -- intentional batching to avoid flooding SMTP.
			await Promise.all(
				batch.map(async (user) => {
					const locale = mail ? await mail.localeOf(user.id) : 'zh-CN'
					const unsubUrl = mail ? await mail.unsubscribeUrl(user.id, 'digest') : null
					const content = buildDigest(locale, unsubUrl)
					const ok = mail
						? await mail.sendDigest({
								to: user.email,
								subject: content.subject,
								text: content.text,
								html: content.html,
								...(content.headers === undefined ? {} : { headers: content.headers }),
							})
						: mailer.sendTransactional({
								to: user.email,
								subject: content.subject,
								text: content.text,
							})
					if (ok) {
						sent += 1
						sentIds.push(user.id)
					} else {
						skipped += 1
					}
				}),
			)
		}

		if (sentIds.length > 0) {
			const emailedAt = new Date(nowMs)
			// One statement: a transaction's connection runs one query at a time (pg 9 refuses overlap).
			await this.ctx.db
				.insert(digestState)
				.values(sentIds.map((userId) => ({ userId, lastEmailedAt: emailedAt })))
				.onConflictDoUpdate({
					target: digestState.userId,
					set: { lastEmailedAt: emailedAt },
				})
		}

		return { sent, skipped }
	}
}

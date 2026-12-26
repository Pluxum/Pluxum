import type {
	ForumApiService,
	ForumApi,
	ForumAuth,
	ForumResult,
	PostAdmitEvent,
	PostAfterWriteEvent,
	PostBeforeWriteEvent,
} from '@pluxum/core'
import {
	errorDetail,
	failure,
	isEntityId,
	isSignedIn,
	noticeDetail,
	noticeFields,
	rateSubject,
	type PermissionNodeDef,
	type Principal,
} from '@pluxum/domain'
import type { PostsApi } from '@pluxum/posts'
import { definePlugin, deterministicUuid } from '@pluxum/sdk'
import { Result } from 'better-result'
import { eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { migrationsDir } from '../migrations.ts'
import { trustProfiles, trustReadThreads, trustTables } from './database.ts'

type _EnsureServices = [ForumApi, ForumApiService, ForumAuth, PostsApi]

export {
	trustProfiles,
	trustReadThreads,
	trustSchema,
	trustTables,
	type TrustTables,
} from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const TRUST_MIGRATIONS_DIR = migrationsDir('trust')

export const TRUST_EXT_ID = 'forum-trust'
export const TRUST_POLICY_ID = 'forum-trust.gates'
export const TRUST_HOOK_ID = 'forum-trust.watch'

const HOUR_MS = 3_600_000
/** What the first heartbeat may credit: the interval the web client reports at. */
const FIRST_HEARTBEAT_SECONDS = 30
/** Links in sanitized post HTML, whose attribute values escape only these characters. */
const LINK_HREF = /<a\s[^>]*?href="([^"]*)"/giu
const ATTRIBUTE_ENTITIES: Readonly<Record<string, string>> = {
	'&amp;': '&',
	'&lt;': '<',
	'&gt;': '>',
	'&quot;': '"',
}

export const TRUST_PERMISSION_NODES: readonly PermissionNodeDef[] = Object.freeze([
	{
		node: 'trust.manage',
		label: '管理信任等级',
		description: '手动指定或重置成员的信任等级',
		default: 'admin',
		contextual: false,
	},
	{
		node: 'trust.links',
		label: '发送外部链接',
		description: '发帖或编辑时携带外部 http(s) 链接（TL1 起自动解锁）',
		default: 'admin',
		contextual: false,
	},
])

const intField = (title: string, min: number, max: number, fallback: number) =>
	z.number().int().min(min).max(max).default(fallback).meta({ title })

export const ForumTrustConfig = z.object({
	tl1VisitDays: intField('TL1 所需访问天数', 1, 30, 1),
	tl1ThreadsEntered: intField('TL1 所需阅读主题数', 1, 100, 3),
	tl1ReadSeconds: intField('TL1 所需阅读秒数', 10, 36_000, 120),
	tl2VisitDays: intField('TL2 所需访问天数', 1, 90, 7),
	tl2ThreadsEntered: intField('TL2 所需阅读主题数', 1, 500, 15),
	tl2Posts: intField('TL2 所需发帖数', 1, 500, 5),
	tl2LikesReceived: intField('TL2 所需获赞数', 0, 500, 3),
	tl3VisitDays: intField('TL3 所需访问天数', 1, 365, 30),
	tl3ThreadsEntered: intField('TL3 所需阅读主题数', 1, 2000, 50),
	tl3Posts: intField('TL3 所需发帖数', 1, 2000, 20),
	tl3LikesReceived: intField('TL3 所需获赞数', 0, 2000, 15),
	tl0BlockExternalLinks: z
		.boolean()
		.default(true)
		.meta({ title: 'TL0 禁止发表外链', 'x-ui': { widget: 'switch' } }),
	tl0HourlyPostLimit: intField('TL0 每小时最多发帖/回复', 1, 100, 5),
})
export type ForumTrustConfig = z.infer<typeof ForumTrustConfig>

export const TRUST_LABELS: Readonly<Record<number, string>> = Object.freeze({
	0: 'TL0 新手',
	1: 'TL1 基本成员',
	2: 'TL2 活跃成员',
	3: 'TL3 核心成员',
})

export type UserTrustExt = Readonly<{
	level: number
	label: string
	pinned: boolean
}>

const TrustDetail = z.object({
	computedLevel: z.number().int().min(0).max(3),
	pinnedLevel: z.number().int().min(0).max(3).nullable(),
	visitDays: z.number().int().min(0),
	threadsEntered: z.number().int().min(0),
	readSeconds: z.number().int().min(0),
	posts: z.number().int().min(0),
	likesReceived: z.number().int().min(0),
	canPostLinks: z.boolean(),
	nextRequirements: z
		.object({
			targetLevel: z.number().int(),
			visitDays: z.number().int(),
			threadsEntered: z.number().int(),
			readSeconds: z.number().int(),
			posts: z.number().int(),
			likesReceived: z.number().int(),
		})
		.nullable(),
})

/**
 * Everyone may see a member's level. The figures behind it count anonymous posts and reading, so
 * only the member and those who set levels get them.
 */
const TrustStatusDto = z.object({
	userId: z.string(),
	level: z.number().int().min(0).max(3),
	label: z.string(),
	...TrustDetail.partial().shape,
})
type TrustStatus = z.infer<typeof TrustStatusDto>
type TrustRow = typeof trustProfiles.$inferSelect
type TrustActivity = Readonly<{ posts: number; likesReceived: number }>

const StatusInput = z.object({
	userId: z.string().max(64).optional(),
})

const HeartbeatInput = z.object({
	threadId: z.string().max(64),
	seconds: z.number().int().min(1).max(300),
})

const SetLevelInput = z.object({
	userId: z.string().max(64),
	level: z.number().int().min(0).max(3).nullable(),
})

function utcDay(date = new Date()): string {
	return date.toISOString().slice(0, 10)
}

function noticeIdFor(userId: string, level: number): string {
	return deterministicUuid(`trust:${userId}:${level}`)
}

function linkTargets(html: string): string[] {
	return [...html.matchAll(LINK_HREF)].map((match) =>
		(match[1] ?? '').replaceAll(
			/&(?:amp|lt|gt|quot);/g,
			(entity) => ATTRIBUTE_ENTITIES[entity] ?? '',
		),
	)
}

/**
 * Progressive trust levels TL0–TL3 (信任等级).
 * Evaluates activity stats, blocks TL0 external links via permission policies + synchronous
 * post hooks, limits TL0 hourly posting frequency, and notifies members when promoted.
 */
export class ForumTrustPlugin extends definePlugin({
	id: 'trust',
	inject: ['forum', 'api', 'auth', 'posts'],
	config: ForumTrustConfig,
	database: trustTables,
	sudo: { disable: true },
}) {
	/** Cached effective trust level per user so `permissionPolicy` and `beforeWrite` stay synchronous. */
	private readonly levelCache = new Map<string, number>()

	override async setup(): Promise<void> {
		const existing = await this.ctx.db
			.select({
				userId: trustProfiles.userId,
				level: trustProfiles.level,
				pinnedLevel: trustProfiles.pinnedLevel,
			})
			.from(trustProfiles)
		for (const row of existing) {
			this.levelCache.set(row.userId, row.pinnedLevel ?? row.level)
		}

		this.forum.registerPermissions({
			id: TRUST_EXT_ID,
			label: '信任等级',
			nodes: TRUST_PERMISSION_NODES,
		})
		this.forum.registerPermissionPolicy({
			id: TRUST_POLICY_ID,
			evaluate: ({ principal, action }) => {
				if (!isSignedIn(principal) || principal.userId === null) return 'abstain'
				if (action !== 'trust.links') return 'abstain'
				const effective = this.levelCache.get(principal.userId) ?? 0
				return effective >= 1 ? 'allow' : 'abstain'
			},
		})
		this.forum.registerPostHook({
			id: TRUST_HOOK_ID,
			admit: (event) => this.admitWrite(event),
			beforeWrite: (event) => this.checkLinks(event),
			afterWrite: (event) => this.onPostWritten(event),
		})
		this.forum.registerUserRemoval({
			id: `${TRUST_EXT_ID}.removal`,
			remove: async ({ userId }) => {
				await this.ctx.db.delete(trustProfiles).where(eq(trustProfiles.userId, userId))
				await this.ctx.db.delete(trustReadThreads).where(eq(trustReadThreads.userId, userId))
				this.levelCache.delete(userId)
			},
		})
		this.forum.registerEntityExtension({
			id: TRUST_EXT_ID,
			entity: 'user',
			load: (userIds) => this.userExt(userIds),
		})
		this.forum.registerUiSlots({
			id: TRUST_EXT_ID,
			slots: ['user.header', 'thread.view', 'user.profile.tabs'],
		})
		this.api.registerExtAction({
			extId: TRUST_EXT_ID,
			action: 'status',
			method: 'GET',
			login: false,
			input: StatusInput,
			output: TrustStatusDto,
			handle: ({ principal, input }) => this.getStatus(principal, input.userId),
		})
		this.api.registerExtAction({
			extId: TRUST_EXT_ID,
			action: 'heartbeat',
			method: 'POST',
			login: true,
			input: HeartbeatInput,
			output: TrustStatusDto,
			// Every open thread tab reports twice a minute.
			rate: { limit: 60, windowSeconds: 60, bucket: 'actions' },
			handle: ({ principal, input }) => this.recordHeartbeat(principal, input),
		})
		this.api.registerExtAction({
			extId: TRUST_EXT_ID,
			action: 'set-level',
			method: 'POST',
			login: true,
			input: SetLevelInput,
			output: TrustStatusDto,
			handle: ({ principal, input }) => this.setLevel(principal, input.userId, input.level),
		})
		this.ctx.onDispose(() => {
			this.levelCache.clear()
		})
	}

	private isStaff(principal: Principal): boolean {
		return principal.roles.includes('admin') || principal.roles.includes('moderator')
	}

	/** Takes a TL0 member's write out of the hour's allowance; a bot spends its owner's. */
	private async admitWrite(event: PostAdmitEvent) {
		if (event.kind !== 'thread.create' && event.kind !== 'post.create') return undefined
		const userId = rateSubject(event.principal)
		if (userId === null || this.isStaff(event.principal)) return undefined
		if ((this.levelCache.get(userId) ?? 0) > 0) return undefined
		const verdict = await this.ctx.rates.consume(
			`tl0:${userId}`,
			this.ctx.config.tl0HourlyPostLimit,
			HOUR_MS,
		)
		if (verdict.allowed) return undefined
		return {
			code: 'rate_limited' as const,
			...errorDetail('rate.limited', {
				bucket: event.kind === 'thread.create' ? 'threads' : 'replies',
				seconds: Math.max(1, Math.ceil(verdict.retryAfterMs / 1000)),
			}),
		}
	}

	/** Whether the body, as readers will see it, links anywhere but this forum. */
	private linksOutside(body: string): boolean {
		const preview = this.forum.previewBody(body)
		if (preview.isErr()) return false
		const origin = this.auth.publicOrigin()
		// Relative links stay on the base; without a public address no absolute link is ours.
		const base = new URL(origin ?? 'http://forum.invalid').origin
		return linkTargets(preview.value.bodyHtml).some((href) => {
			const url = URL.parse(href, base)
			if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) return false
			return url.origin !== base
		})
	}

	private checkLinks(event: PostBeforeWriteEvent) {
		if (
			event.kind !== 'thread.create' &&
			event.kind !== 'post.create' &&
			event.kind !== 'post.update'
		) {
			return undefined
		}
		if (!this.ctx.config.tl0BlockExternalLinks || this.isStaff(event.principal)) return undefined
		if (this.forum.can(event.principal, 'trust.links', { categoryId: event.categoryId })) {
			return undefined
		}
		if (!this.linksOutside(event.body)) return undefined
		return {
			code: 'forbidden' as const,
			...errorDetail('trust.links_locked', { minLevel: 1 }),
		}
	}

	private async onPostWritten(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind !== 'thread.created' && event.kind !== 'post.created') return
		await this.recompute(event.authorId, {})
	}

	async userExt(userIds: readonly string[]): Promise<Map<string, UserTrustExt>> {
		const ids = userIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.ctx.db
			.select()
			.from(trustProfiles)
			.where(inArray(trustProfiles.userId, ids))
		const rowById = new Map(rows.map((r) => [r.userId, r]))
		const out = new Map<string, UserTrustExt>()
		for (const id of ids) {
			const row = rowById.get(id)
			const level = row ? (row.pinnedLevel ?? row.level) : 0
			out.set(id, {
				level,
				label: TRUST_LABELS[level] ?? `TL${level}`,
				pinned: row?.pinnedLevel !== null && row?.pinnedLevel !== undefined,
			})
		}
		return out
	}

	/** Reads what is stored; only the member's own heartbeats record visits. */
	async getStatus(
		principal: Principal,
		requestedUserId?: string,
	): Promise<ForumResult<TrustStatus>> {
		const targetId = requestedUserId ?? principal.userId
		if (targetId === null || !isEntityId(targetId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		}
		const user = await this.forum.getUser(targetId)
		if (user.isErr()) return Result.err(user.error)
		const [row] = await this.ctx.db
			.select()
			.from(trustProfiles)
			.where(eq(trustProfiles.userId, targetId))
		if (principal.userId !== targetId && !this.forum.can(principal, 'trust.manage')) {
			const level = row ? (row.pinnedLevel ?? row.level) : 0
			return Result.ok({ userId: targetId, level, label: TRUST_LABELS[level] ?? `TL${level}` })
		}
		return Result.ok(this.statusOf(targetId, row, await this.activityOf(targetId)))
	}

	async recordHeartbeat(
		principal: Principal,
		input: z.infer<typeof HeartbeatInput>,
	): Promise<ForumResult<TrustStatus>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locateThread(principal, input.threadId)
		if (located.isErr()) return Result.err(located.error)
		const [firstRead] = await this.ctx.db
			.insert(trustReadThreads)
			.values({ userId, threadId: located.value.threadId })
			.onConflictDoNothing()
			.returning()
		return Result.ok(
			await this.recompute(userId, {
				addThread: firstRead === undefined ? 0 : 1,
				heartbeatSeconds: input.seconds,
			}),
		)
	}

	async setLevel(
		principal: Principal,
		userId: string,
		level: number | null,
	): Promise<ForumResult<TrustStatus>> {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!this.forum.can(principal, 'trust.manage', {})) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		if (!isEntityId(userId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		}
		const user = await this.forum.getUser(userId)
		if (user.isErr()) return Result.err(user.error)
		return Result.ok(await this.recompute(userId, { pinnedOverride: level }))
	}

	private computeLevel(stats: {
		visitDays: number
		threadsEntered: number
		readSeconds: number
		posts: number
		likesReceived: number
	}): number {
		const c = this.ctx.config
		if (
			stats.visitDays >= c.tl3VisitDays &&
			stats.threadsEntered >= c.tl3ThreadsEntered &&
			stats.posts >= c.tl3Posts &&
			stats.likesReceived >= c.tl3LikesReceived
		) {
			return 3
		}
		if (
			stats.visitDays >= c.tl2VisitDays &&
			stats.threadsEntered >= c.tl2ThreadsEntered &&
			stats.posts >= c.tl2Posts &&
			stats.likesReceived >= c.tl2LikesReceived
		) {
			return 2
		}
		if (
			stats.visitDays >= c.tl1VisitDays &&
			stats.threadsEntered >= c.tl1ThreadsEntered &&
			stats.readSeconds >= c.tl1ReadSeconds
		) {
			return 1
		}
		return 0
	}

	private nextRequirementsOf(effective: number) {
		const c = this.ctx.config
		if (effective === 0) {
			return {
				targetLevel: 1,
				visitDays: c.tl1VisitDays,
				threadsEntered: c.tl1ThreadsEntered,
				readSeconds: c.tl1ReadSeconds,
				posts: 0,
				likesReceived: 0,
			}
		}
		if (effective === 1) {
			return {
				targetLevel: 2,
				visitDays: c.tl2VisitDays,
				threadsEntered: c.tl2ThreadsEntered,
				readSeconds: c.tl1ReadSeconds,
				posts: c.tl2Posts,
				likesReceived: c.tl2LikesReceived,
			}
		}
		if (effective === 2) {
			return {
				targetLevel: 3,
				visitDays: c.tl3VisitDays,
				threadsEntered: c.tl3ThreadsEntered,
				readSeconds: c.tl1ReadSeconds,
				posts: c.tl3Posts,
				likesReceived: c.tl3LikesReceived,
			}
		}
		return null
	}

	private async activityOf(userId: string): Promise<TrustActivity> {
		const [activity, received] = await Promise.all([
			this.forum.userActivityStats(userId),
			this.posts.receivedCounts(userId),
		])
		return { posts: activity?.postCount ?? 0, likesReceived: received.likes + received.useful }
	}

	/** The full status of a stored row (none yet for a member never seen). */
	private statusOf(
		userId: string,
		row: TrustRow | undefined,
		activity: TrustActivity,
	): TrustStatus {
		const computedLevel = row?.level ?? 0
		const pinnedLevel = row?.pinnedLevel ?? null
		const level = pinnedLevel ?? computedLevel
		return {
			userId,
			level,
			computedLevel,
			pinnedLevel,
			label: TRUST_LABELS[level] ?? `TL${level}`,
			visitDays: row?.visitDays ?? 0,
			threadsEntered: row?.threadsEntered ?? 0,
			readSeconds: row?.readSeconds ?? 0,
			...activity,
			canPostLinks: !this.ctx.config.tl0BlockExternalLinks || level >= 1,
			nextRequirements: this.nextRequirementsOf(level),
		}
	}

	private async recompute(
		userId: string,
		delta: Readonly<{
			addThread?: number
			/** Set for the member's own heartbeat, which also counts as visiting today. */
			heartbeatSeconds?: number
			pinnedOverride?: number | null
		}>,
	): Promise<TrustStatus> {
		const activity = await this.activityOf(userId)

		const { previous, row } = await this.ctx.db.transaction(async (tx) => {
			const [current] = await tx
				.select()
				.from(trustProfiles)
				.where(eq(trustProfiles.userId, userId))
				.for('update')

			const now = new Date()
			const today = utcDay(now)
			const beat = delta.heartbeatSeconds
			// Never more than the time that has passed, however many tabs report.
			const elapsed = current?.lastHeartbeatAt
				? Math.max(0, Math.round((now.getTime() - current.lastHeartbeatAt.getTime()) / 1000))
				: FIRST_HEARTBEAT_SECONDS
			const visitsToday = beat !== undefined && current?.lastVisitDay !== today
			const stats = {
				visitDays: (current?.visitDays ?? 0) + (visitsToday ? 1 : 0),
				threadsEntered: (current?.threadsEntered ?? 0) + (delta.addThread ?? 0),
				readSeconds: (current?.readSeconds ?? 0) + Math.min(beat ?? 0, elapsed),
			}
			const next = {
				...stats,
				level: this.computeLevel({ ...stats, ...activity }),
				pinnedLevel:
					delta.pinnedOverride !== undefined
						? delta.pinnedOverride
						: (current?.pinnedLevel ?? null),
				lastVisitDay: beat === undefined ? (current?.lastVisitDay ?? null) : today,
				lastHeartbeatAt: beat === undefined ? (current?.lastHeartbeatAt ?? null) : now,
				updatedAt: now,
			}
			const [saved] = await tx
				.insert(trustProfiles)
				.values({ userId, ...next })
				.onConflictDoUpdate({ target: trustProfiles.userId, set: next })
				.returning()
			if (!saved) throw new Error('Trust profile upsert returned no row')
			return { previous: current, row: saved }
		})

		const status = this.statusOf(userId, row, activity)
		this.levelCache.set(userId, status.level)
		if (status.level > (previous ? (previous.pinnedLevel ?? previous.level) : 0)) {
			await this.notifyPromotion(userId, status.level)
		}
		return status
	}

	private async notifyPromotion(userId: string, level: number): Promise<void> {
		try {
			await this.forum.deliverNotification({
				id: noticeIdFor(userId, level),
				recipientId: userId,
				kind: 'trust.upgraded',
				...noticeFields(noticeDetail('notice.trust_upgraded', { level })),
				path: '/',
				createdAt: new Date().toISOString(),
			})
		} catch (error) {
			this.ctx.log.error('could not send trust upgrade notice', { error, userId, level })
		}
	}
}

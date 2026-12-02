import { createHash } from 'node:crypto'
import {
	errorDetail,
	failure,
	isEntityId,
	isSignedIn,
	noticeDetail,
	type ForumNotification,
	type NoticeDetail,
	type PermissionNodeDef,
	type Principal,
} from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import {
	ForumCorePlugin,
	type ForumResult,
	type PostAdmitEvent,
	type PostAfterWriteEvent,
	type PostBeforeWriteEvent,
} from '@pluxum/core'
import { ForumReactionsPlugin } from '@pluxum/reactions'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import { eq, sql } from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import * as v from 'valibot'
import * as f from 'valibot-form'
import { TrustDatabase, trustProfiles } from './database'
import { TrustWorkbench, type TrustStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

export const TRUST_EXT_ID = 'forum-trust'
export const TRUST_POLICY_ID = 'forum-trust.gates'
export const TRUST_HOOK_ID = 'forum-trust.watch'

const HOUR_MS = 3_600_000
const EXTERNAL_URL_RE = /https?:\/\/[^\s)>"']+/iu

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
	v.optional(
		v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max), f.formMeta({ title })),
		fallback,
	)

export const ForumTrustConfig = v.object({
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
	tl0BlockExternalLinks: v.optional(
		v.pipe(v.boolean(), f.formMeta({ title: 'TL0 禁止发表外链' })),
		true,
	),
	tl0HourlyPostLimit: intField('TL0 每小时最多发帖/回复', 1, 100, 5),
})
export type ForumTrustConfig = v.InferOutput<typeof ForumTrustConfig>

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

const TrustStatusDto = Type.Object({
	userId: Type.String(),
	level: Type.Integer({ minimum: 0, maximum: 3 }),
	computedLevel: Type.Integer({ minimum: 0, maximum: 3 }),
	pinnedLevel: Type.Union([Type.Integer({ minimum: 0, maximum: 3 }), Type.Null()]),
	label: Type.String(),
	visitDays: Type.Integer({ minimum: 0 }),
	threadsEntered: Type.Integer({ minimum: 0 }),
	readSeconds: Type.Integer({ minimum: 0 }),
	posts: Type.Integer({ minimum: 0 }),
	likesReceived: Type.Integer({ minimum: 0 }),
	canPostLinks: Type.Boolean(),
	nextRequirements: Type.Union([
		Type.Object({
			targetLevel: Type.Integer(),
			visitDays: Type.Integer(),
			threadsEntered: Type.Integer(),
			readSeconds: Type.Integer(),
			posts: Type.Integer(),
			likesReceived: Type.Integer(),
		}),
		Type.Null(),
	]),
})

const StatusInput = Type.Object({
	userId: Type.Optional(Type.String({ maxLength: 64 })),
})

const HeartbeatInput = Type.Object({
	threadId: Type.String({ maxLength: 64 }),
	seconds: Type.Integer({ minimum: 1, maximum: 300 }),
})

const SetLevelInput = Type.Object({
	userId: Type.String({ maxLength: 64 }),
	level: Type.Union([Type.Integer({ minimum: 0, maximum: 3 }), Type.Null()]),
})

function utcDay(date = new Date()): string {
	return date.toISOString().slice(0, 10)
}

function noticeIdFor(userId: string, level: number): string {
	const hex = createHash('sha256').update(`trust:${userId}:${level}`).digest('hex')
	const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function noticeFields(
	detail: NoticeDetail,
): Pick<ForumNotification, 'title' | 'titleKey' | 'titleParams'> {
	return { title: detail.title, titleKey: detail.key, titleParams: detail.params }
}

/**
 * Progressive trust levels TL0–TL3 (信任等级).
 * Evaluates activity stats, blocks TL0 external links via permission policies + synchronous
 * post hooks, limits TL0 hourly posting frequency, and notifies members when promoted.
 */
@Plugin({ displayName: 'Pluxum Trust', startTimeoutMs: 30_000 })
export class ForumTrustPlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof TrustDatabase>
	private readonly config = this.configs.use(ForumTrustConfig)
	/** Cached effective trust level per user so `permissionPolicy` and `beforeWrite` stay synchronous. */
	private readonly levelCache = new Map<string, number>()
	/** Sliding 1h write timestamps per TL0 user. */
	private readonly recentWrites = new Map<string, number[]>()
	/** Deduplicated `(userId:threadId)` pairs visited in this run for `threadsEntered`. */
	private readonly visitedPairs = new Map<string, Set<string>>()

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
		private readonly reactions: ForumReactionsPlugin,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(TrustDatabase)
		const existing = await this.database.read((db) =>
			db
				.select({
					userId: trustProfiles.userId,
					level: trustProfiles.level,
					pinnedLevel: trustProfiles.pinnedLevel,
				})
				.from(trustProfiles),
		)
		for (const row of existing) {
			this.levelCache.set(row.userId, row.pinnedLevel ?? row.level)
		}

		this.ctx.effects.defer(
			this.core.registerPermissions({
				id: TRUST_EXT_ID,
				label: '信任等级',
				nodes: TRUST_PERMISSION_NODES,
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPermissionPolicy({
				id: TRUST_POLICY_ID,
				evaluate: ({ principal, action }) => {
					if (!isSignedIn(principal) || principal.userId === null) return 'abstain'
					if (action !== 'trust.links') return 'abstain'
					const effective = this.levelCache.get(principal.userId) ?? 0
					return effective >= 1 ? 'allow' : 'abstain'
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPostHook({
				id: TRUST_HOOK_ID,
				admit: (event) => this.admitWrite(event),
				beforeWrite: (event) => this.checkLinks(event),
				afterWrite: (event) => this.onPostWritten(event),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUserRemoval({
				id: `${TRUST_EXT_ID}.removal`,
				remove: async ({ userId }) => {
					await this.database.transaction((tx) =>
						tx.delete(trustProfiles).where(eq(trustProfiles.userId, userId)),
					)
					this.levelCache.delete(userId)
					this.recentWrites.delete(userId)
					this.visitedPairs.delete(userId)
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: TRUST_EXT_ID,
				entity: 'user',
				load: (userIds) => this.userExt(userIds),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: TRUST_EXT_ID,
				slots: ['user.header', 'thread.view', 'user.profile.tabs'],
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: TRUST_EXT_ID,
				action: 'status',
				method: 'GET',
				login: false,
				input: StatusInput,
				output: TrustStatusDto,
				handle: ({ principal, input }) => this.getStatus(principal, input.userId),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: TRUST_EXT_ID,
				action: 'heartbeat',
				method: 'POST',
				login: true,
				input: HeartbeatInput,
				output: TrustStatusDto,
				handle: ({ principal, input }) => this.recordHeartbeat(principal, input),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: TRUST_EXT_ID,
				action: 'set-level',
				method: 'POST',
				login: true,
				input: SetLevelInput,
				output: TrustStatusDto,
				handle: ({ principal, input }) => this.setLevel(principal, input.userId, input.level),
			}),
		)
		this.ctx.effects.defer(() => {
			this.levelCache.clear()
			this.recentWrites.clear()
			this.visitedPairs.clear()
		})
		this.ctx.service(WorkbenchRef)?.publish(TrustWorkbench, {
			trust: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<TrustStatus> {
		const rows = await this.database.read((db) =>
			db
				.select({
					effective: sql<number>`coalesce(${trustProfiles.pinnedLevel}, ${trustProfiles.level})`,
					value: sql<number>`count(*)::int`,
				})
				.from(trustProfiles)
				.groupBy(sql`coalesce(${trustProfiles.pinnedLevel}, ${trustProfiles.level})`),
		)
		const byLevel = new Map(rows.map((r) => [r.effective, r.value]))
		return {
			tl0: byLevel.get(0) ?? 0,
			tl1: byLevel.get(1) ?? 0,
			tl2: byLevel.get(2) ?? 0,
			tl3: byLevel.get(3) ?? 0,
		}
	}

	private isStaff(principal: Principal): boolean {
		return principal.roles.includes('admin') || principal.roles.includes('moderator')
	}

	private admitWrite(event: PostAdmitEvent) {
		if (event.kind !== 'thread.create' && event.kind !== 'post.create') return undefined
		const userId = event.principal.userId
		if (userId === null || this.isStaff(event.principal)) return undefined
		const level = this.levelCache.get(userId) ?? 0
		if (level > 0) return undefined
		const now = Date.now()
		const cutoff = now - HOUR_MS
		const recent = (this.recentWrites.get(userId) ?? []).filter((ts) => ts > cutoff)
		this.recentWrites.set(userId, recent)
		if (recent.length >= this.config.tl0HourlyPostLimit) {
			const oldest = recent[0] ?? now
			const seconds = Math.max(1, Math.ceil((oldest + HOUR_MS - now) / 1000))
			return {
				code: 'rate_limited' as const,
				...errorDetail('rate.limited', {
					bucket: event.kind === 'thread.create' ? 'threads' : 'replies',
					seconds,
				}),
			}
		}
		return undefined
	}

	private checkLinks(event: PostBeforeWriteEvent) {
		if (
			event.kind !== 'thread.create' &&
			event.kind !== 'post.create' &&
			event.kind !== 'post.update'
		) {
			return undefined
		}
		if (!this.config.tl0BlockExternalLinks || this.isStaff(event.principal)) return undefined
		if (!EXTERNAL_URL_RE.test(event.body)) return undefined
		if (this.core.can(event.principal, 'trust.links', { categoryId: event.categoryId })) {
			return undefined
		}
		return {
			code: 'forbidden' as const,
			...errorDetail('trust.links_locked', { minLevel: 1 }),
		}
	}

	private async onPostWritten(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind !== 'thread.created' && event.kind !== 'post.created') return
		const now = Date.now()
		const recent = (this.recentWrites.get(event.authorId) ?? []).filter((ts) => ts > now - HOUR_MS)
		recent.push(now)
		this.recentWrites.set(event.authorId, recent)
		await this.recompute(event.authorId, {})
	}

	async userExt(userIds: readonly string[]): Promise<Map<string, UserTrustExt>> {
		const ids = userIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.database.read((db) => db.select().from(trustProfiles))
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

	async getStatus(
		principal: Principal,
		requestedUserId?: string,
	): Promise<ForumResult<Static<typeof TrustStatusDto>>> {
		const targetId = requestedUserId ?? principal.userId
		if (targetId === null || !isEntityId(targetId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		}
		const user = await this.core.getUser(targetId)
		if (user.isErr()) return Result.err(user.error)
		return Result.ok(await this.recompute(targetId, {}))
	}

	async recordHeartbeat(
		principal: Principal,
		input: Static<typeof HeartbeatInput>,
	): Promise<ForumResult<Static<typeof TrustStatusDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.core.locateThread(principal, input.threadId)
		if (located.isErr()) return Result.err(located.error)
		let seen = this.visitedPairs.get(userId)
		if (!seen) {
			seen = new Set()
			this.visitedPairs.set(userId, seen)
		}
		const newThread = !seen.has(located.value.threadId)
		if (newThread) {
			if (seen.size > 200) seen.clear()
			seen.add(located.value.threadId)
		}
		return Result.ok(
			await this.recompute(userId, {
				addThread: newThread ? 1 : 0,
				addSeconds: input.seconds,
			}),
		)
	}

	async setLevel(
		principal: Principal,
		userId: string,
		level: number | null,
	): Promise<ForumResult<Static<typeof TrustStatusDto>>> {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!this.core.can(principal, 'trust.manage', {})) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		if (!isEntityId(userId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		}
		const user = await this.core.getUser(userId)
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
		const c = this.config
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
		const c = this.config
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

	private async recompute(
		userId: string,
		delta: Readonly<{
			addThread?: number
			addSeconds?: number
			pinnedOverride?: number | null
		}>,
	): Promise<Static<typeof TrustStatusDto>> {
		const [activity, rx] = await Promise.all([
			this.core.userActivityStats(userId),
			this.reactions.receivedCounts(userId),
		])
		const posts = activity?.postCount ?? 0
		const likesReceived = rx.likes + rx.useful
		const today = utcDay()

		const updated = await this.database.transaction(async (tx) => {
			const [current] = await tx
				.select()
				.from(trustProfiles)
				.where(eq(trustProfiles.userId, userId))

			const prevEffective = current ? (current.pinnedLevel ?? current.level) : 0
			const visitDays = current
				? current.lastVisitDay === today
					? current.visitDays
					: current.visitDays + 1
				: 1
			const threadsEntered = (current?.threadsEntered ?? 0) + (delta.addThread ?? 0)
			const readSeconds = (current?.readSeconds ?? 0) + (delta.addSeconds ?? 0)
			const computed = this.computeLevel({
				visitDays,
				threadsEntered,
				readSeconds,
				posts,
				likesReceived,
			})
			const pinnedLevel =
				delta.pinnedOverride !== undefined ? delta.pinnedOverride : (current?.pinnedLevel ?? null)
			const effective = pinnedLevel ?? computed

			await tx
				.insert(trustProfiles)
				.values({
					userId,
					level: computed,
					pinnedLevel,
					threadsEntered,
					readSeconds,
					visitDays,
					lastVisitDay: today,
					updatedAt: new Date(),
				})
				.onConflictDoUpdate({
					target: trustProfiles.userId,
					set: {
						level: computed,
						pinnedLevel,
						threadsEntered,
						readSeconds,
						visitDays,
						lastVisitDay: today,
						updatedAt: new Date(),
					},
				})

			return {
				prevEffective,
				computed,
				pinnedLevel,
				effective,
				visitDays,
				threadsEntered,
				readSeconds,
			}
		})

		this.levelCache.set(userId, updated.effective)
		if (updated.effective > updated.prevEffective) {
			await this.notifyPromotion(userId, updated.effective)
		}

		return {
			userId,
			level: updated.effective,
			computedLevel: updated.computed,
			pinnedLevel: updated.pinnedLevel,
			label: TRUST_LABELS[updated.effective] ?? `TL${updated.effective}`,
			visitDays: updated.visitDays,
			threadsEntered: updated.threadsEntered,
			readSeconds: updated.readSeconds,
			posts,
			likesReceived,
			canPostLinks: !this.config.tl0BlockExternalLinks || updated.effective >= 1,
			nextRequirements: this.nextRequirementsOf(updated.effective),
		}
	}

	private async notifyPromotion(userId: string, level: number): Promise<void> {
		try {
			await this.core.deliverNotification({
				id: noticeIdFor(userId, level),
				recipientId: userId,
				kind: 'trust.upgraded',
				...noticeFields(noticeDetail('notice.trust_upgraded', { level })),
				path: '/',
				createdAt: new Date().toISOString(),
			})
		} catch (error) {
			this.ctx.logger.error('could not send trust upgrade notice', { error, userId, level })
		}
	}
}

import { createHash } from 'node:crypto'
import {
	errorDetail,
	failure,
	isEntityId,
	noticeDetail,
	type ForumNotification,
	type NoticeDetail,
	type Principal,
} from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import {
	ForumCorePlugin,
	type ForumResult,
	type PostAfterWriteEvent,
	type PostBeforeWriteEvent,
} from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import { and, asc, count, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import * as v from 'valibot'
import * as f from 'valibot-form'
import { capsuleSubscribers, ScheduleDatabase, scheduledPosts, timeCapsules } from './database'
import { ScheduleWorkbench, type ScheduleStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

export const SCHEDULE_EXT_ID = 'forum-schedule'
export const SCHEDULE_HOOK_ID = 'forum-schedule.guard'
export const SCHEDULE_POLICY_ID = 'forum-schedule.unlock'

const DAY_MS = 86_400_000
const TICK_INTERVAL_MS = 30_000

export const ForumScheduleConfig = v.object({
	maxScheduleDays: v.optional(
		v.pipe(
			v.number(),
			v.integer(),
			v.minValue(1),
			v.maxValue(365),
			f.formMeta({ title: '最大提前定时天数' }),
		),
		365,
	),
})
export type ForumScheduleConfig = v.InferOutput<typeof ForumScheduleConfig>

export type CapsuleExt = Readonly<{
	unlockAt: string
	unlocked: boolean
	subscriberCount: number
	subscribed: boolean
}>

const CreateScheduleInput = Type.Object({
	anonymous: Type.Optional(Type.Boolean()),
	kind: Type.Union([Type.Literal('thread'), Type.Literal('post')]),
	categoryId: Type.Optional(Type.String({ maxLength: 64 })),
	threadId: Type.Optional(Type.String({ maxLength: 64 })),
	title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
	body: Type.String({ minLength: 1, maxLength: 40_000 }),
	scheduledAt: Type.String({ maxLength: 64 }),
})

const ScheduledPostDto = Type.Object({
	id: Type.String(),
	kind: Type.String(),
	categoryId: Type.Union([Type.String(), Type.Null()]),
	threadId: Type.Union([Type.String(), Type.Null()]),
	title: Type.Union([Type.String(), Type.Null()]),
	body: Type.String(),
	scheduledAt: Type.String(),
	status: Type.String(),
	publishedThreadId: Type.Union([Type.String(), Type.Null()]),
	publishedPostId: Type.Union([Type.String(), Type.Null()]),
	error: Type.Union([Type.String(), Type.Null()]),
})

const ScheduledListDto = Type.Object({
	items: Type.Array(ScheduledPostDto),
})

const CancelInput = Type.Object({ id: Type.String({ maxLength: 64 }) })
const CancelOutput = Type.Object({ id: Type.String(), cancelled: Type.Boolean() })

const CreateCapsuleInput = Type.Object({
	anonymous: Type.Optional(Type.Boolean()),
	categoryId: Type.String({ maxLength: 64 }),
	title: Type.String({ minLength: 1, maxLength: 200 }),
	body: Type.String({ minLength: 1, maxLength: 40_000 }),
	unlockAt: Type.String({ maxLength: 64 }),
})

const CreateCapsuleOutput = Type.Object({
	threadId: Type.String(),
	threadRef: Type.String(),
	postId: Type.String(),
	categorySlug: Type.String(),
	unlockAt: Type.String(),
})

const PostRefInput = Type.Object({ postId: Type.String({ maxLength: 64 }) })
const SubscribeOutput = Type.Object({
	postId: Type.String(),
	subscribed: Type.Boolean(),
	subscriberCount: Type.Integer({ minimum: 0 }),
})
const EmptyInput = Type.Object({})

function parseFutureDate(iso: string, nowMs: number, maxDays: number) {
	const d = new Date(iso)
	if (Number.isNaN(d.getTime()))
		return { ok: false as const, error: failure('invalid', 'request.invalid') }
	if (d.getTime() <= nowMs)
		return { ok: false as const, error: failure('invalid', 'schedule.in_past') }
	if (d.getTime() > nowMs + maxDays * DAY_MS) {
		return { ok: false as const, error: failure('invalid', 'schedule.too_far', { days: maxDays }) }
	}
	return { ok: true as const, date: d }
}

function noticeIdFor(postId: string, userId: string): string {
	const hex = createHash('sha256').update(`capsule:${postId}:${userId}`).digest('hex')
	const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function noticeFields(
	detail: NoticeDetail,
): Pick<ForumNotification, 'title' | 'titleKey' | 'titleParams'> {
	return { title: detail.title, titleKey: detail.key, titleParams: detail.params }
}

/**
 * Scheduled publishing and sealed time capsules (定时发帖 / 时间胶囊).
 * Keeps sealed capsule content strictly out of public APIs until `unlockAt` arrives, then
 * unseals the opening post body and notifies subscribers.
 */
@Plugin({ displayName: 'Pluxum Schedule', startTimeoutMs: 30_000 })
export class ForumSchedulePlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof ScheduleDatabase>
	private readonly config = this.configs.use(ForumScheduleConfig)
	private readonly lockedCapsulePosts = new Set<string>()
	private unlockingPostId: string | null = null

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(ScheduleDatabase)
		const locked = await this.database.read((db) =>
			db
				.select({ postId: timeCapsules.postId })
				.from(timeCapsules)
				.where(isNull(timeCapsules.unlockedAt)),
		)
		for (const row of locked) this.lockedCapsulePosts.add(row.postId)

		this.ctx.effects.defer(
			this.core.registerPermissionPolicy({
				id: SCHEDULE_POLICY_ID,
				evaluate: ({ action, resource }) => {
					if (action !== 'post.edit') return 'abstain'
					if (this.unlockingPostId !== null && resource.postId === this.unlockingPostId) {
						return 'allow'
					}
					return 'abstain'
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPostHook({
				id: SCHEDULE_HOOK_ID,
				beforeWrite: (event) => this.beforePostWrite(event),
				afterWrite: (event) => this.onPostDeleted(event),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUserRemoval({
				id: `${SCHEDULE_EXT_ID}.removal`,
				remove: async ({ userId, ghostId }) => {
					await this.database.transaction(async (tx) => {
						await tx
							.update(scheduledPosts)
							.set({ status: 'cancelled' })
							.where(and(eq(scheduledPosts.authorId, userId), eq(scheduledPosts.status, 'pending')))
						await tx.delete(capsuleSubscribers).where(eq(capsuleSubscribers.userId, userId))
						await tx
							.update(timeCapsules)
							.set({ authorId: ghostId })
							.where(eq(timeCapsules.authorId, userId))
					})
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: SCHEDULE_EXT_ID,
				entity: 'post',
				load: (postIds, viewer) => this.postExt(postIds, viewer),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: SCHEDULE_EXT_ID,
				entity: 'thread',
				load: (threadIds, viewer) => this.threadExt(threadIds, viewer),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: SCHEDULE_EXT_ID,
				slots: ['composer.toolbar', 'thread.badges', 'post.footer', 'user.profile.tabs'],
			}),
		)

		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: SCHEDULE_EXT_ID,
				action: 'create',
				method: 'POST',
				login: true,
				input: CreateScheduleInput,
				output: ScheduledPostDto,
				handle: ({ principal, input }) => this.createScheduled(principal, input),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: SCHEDULE_EXT_ID,
				action: 'mine',
				method: 'GET',
				login: true,
				input: EmptyInput,
				output: ScheduledListDto,
				handle: ({ principal }) => this.listMine(principal),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: SCHEDULE_EXT_ID,
				action: 'cancel',
				method: 'POST',
				login: true,
				input: CancelInput,
				output: CancelOutput,
				handle: ({ principal, input }) => this.cancelScheduled(principal, input.id),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: SCHEDULE_EXT_ID,
				action: 'create-capsule',
				method: 'POST',
				login: true,
				input: CreateCapsuleInput,
				output: CreateCapsuleOutput,
				handle: ({ principal, input }) => this.createCapsule(principal, input),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: SCHEDULE_EXT_ID,
				action: 'subscribe',
				method: 'POST',
				login: true,
				input: PostRefInput,
				output: SubscribeOutput,
				handle: ({ principal, input }) => this.setSubscription(principal, input.postId, true),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: SCHEDULE_EXT_ID,
				action: 'unsubscribe',
				method: 'POST',
				login: true,
				input: PostRefInput,
				output: SubscribeOutput,
				handle: ({ principal, input }) => this.setSubscription(principal, input.postId, false),
			}),
		)

		const timer = setInterval(() => {
			void this.tick().catch((error: unknown) => {
				this.ctx.logger.error('schedule tick failed', { error })
			})
		}, TICK_INTERVAL_MS)
		this.ctx.effects.defer(() => {
			clearInterval(timer)
			this.lockedCapsulePosts.clear()
		})

		this.ctx.service(WorkbenchRef)?.publish(ScheduleWorkbench, {
			schedule: () => ({
				load: async () => ({ status: await this.workbenchStatus() }),
				actions: {
					tickNow: async () => {
						const res = await this.tick()
						return {
							ok: true,
							message: `已发布 ${res.published} 篇定时帖，解封 ${res.unlocked} 个时间胶囊`,
						}
					},
				},
			}),
		})
	}

	private async workbenchStatus(): Promise<ScheduleStatus> {
		const [[pendingRow], [capsuleRow]] = await this.database.read((db) =>
			Promise.all([
				db
					.select({ value: count() })
					.from(scheduledPosts)
					.where(eq(scheduledPosts.status, 'pending')),
				db.select({ value: count() }).from(timeCapsules).where(isNull(timeCapsules.unlockedAt)),
			]),
		)
		return { pendingPosts: pendingRow?.value ?? 0, lockedCapsules: capsuleRow?.value ?? 0 }
	}

	private beforePostWrite(event: PostBeforeWriteEvent) {
		if (event.kind !== 'post.update') return undefined
		if (!this.lockedCapsulePosts.has(event.postId)) return undefined
		if (this.unlockingPostId === event.postId) return undefined
		return { code: 'forbidden' as const, ...errorDetail('capsule.locked_edit') }
	}

	private async onPostDeleted(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind === 'thread.deleted') {
			const removed = await this.database.transaction(async (tx) => {
				await tx
					.update(scheduledPosts)
					.set({ status: 'cancelled' })
					.where(
						and(eq(scheduledPosts.threadId, event.threadId), eq(scheduledPosts.status, 'pending')),
					)
				const rows = await tx
					.delete(timeCapsules)
					.where(eq(timeCapsules.threadId, event.threadId))
					.returning({ postId: timeCapsules.postId })
				if (rows.length > 0) {
					await tx.delete(capsuleSubscribers).where(
						inArray(
							capsuleSubscribers.postId,
							rows.map((r) => r.postId),
						),
					)
				}
				return rows
			})
			for (const r of removed) this.lockedCapsulePosts.delete(r.postId)
		}
	}

	async postExt(postIds: readonly string[], viewer: Principal): Promise<Map<string, CapsuleExt>> {
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const [rows, counts, mine] = await this.database.read((db) =>
			Promise.all([
				db
					.select({
						postId: timeCapsules.postId,
						unlockAt: timeCapsules.unlockAt,
						unlockedAt: timeCapsules.unlockedAt,
					})
					.from(timeCapsules)
					.where(inArray(timeCapsules.postId, ids)),
				db
					.select({ postId: capsuleSubscribers.postId, value: sql<number>`count(*)::int` })
					.from(capsuleSubscribers)
					.where(inArray(capsuleSubscribers.postId, ids))
					.groupBy(capsuleSubscribers.postId),
				viewer.userId === null
					? Promise.resolve([])
					: db
							.select({ postId: capsuleSubscribers.postId })
							.from(capsuleSubscribers)
							.where(
								and(
									inArray(capsuleSubscribers.postId, ids),
									eq(capsuleSubscribers.userId, viewer.userId),
								),
							),
			]),
		)
		const countMap = new Map(counts.map((c) => [c.postId, c.value]))
		const mineSet = new Set(mine.map((m) => m.postId))
		return new Map(
			rows.map((r) => [
				r.postId,
				{
					unlockAt: r.unlockAt.toISOString(),
					unlocked: r.unlockedAt !== null,
					subscriberCount: countMap.get(r.postId) ?? 0,
					subscribed: mineSet.has(r.postId),
				},
			]),
		)
	}

	async threadExt(
		threadIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, CapsuleExt>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.database.read((db) =>
			db
				.select({
					postId: timeCapsules.postId,
					threadId: timeCapsules.threadId,
					unlockAt: timeCapsules.unlockAt,
					unlockedAt: timeCapsules.unlockedAt,
				})
				.from(timeCapsules)
				.where(inArray(timeCapsules.threadId, ids)),
		)
		if (rows.length === 0) return new Map()
		const postMap = await this.postExt(
			rows.map((r) => r.postId),
			viewer,
		)
		const out = new Map<string, CapsuleExt>()
		for (const r of rows) {
			const ext = postMap.get(r.postId)
			if (ext) out.set(r.threadId, ext)
		}
		return out
	}

	async createScheduled(
		principal: Principal,
		input: Static<typeof CreateScheduleInput>,
	): Promise<ForumResult<Static<typeof ScheduledPostDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const parsedDate = parseFutureDate(input.scheduledAt, Date.now(), this.config.maxScheduleDays)
		if (!parsedDate.ok) return Result.err(parsedDate.error)

		if (input.kind === 'thread') {
			if (!input.categoryId || !isEntityId(input.categoryId)) {
				return Result.err(failure('not_found', 'entity.not_found', { entity: 'category' }))
			}
			const cats = await this.core.listCategories(principal)
			const cat = cats.find((c) => c.id === input.categoryId)
			if (!cat) return Result.err(failure('not_found', 'entity.not_found', { entity: 'category' }))
			if (!cat.can.createThread) return Result.err(failure('forbidden', 'permission.denied'))
			if (cat.kind === 'board' && (!input.title || input.title.trim() === '')) {
				return Result.err(failure('invalid', 'field.required', { field: 'title' }))
			}
		} else {
			if (!input.threadId) {
				return Result.err(failure('not_found', 'entity.not_found', { entity: 'thread' }))
			}
			const located = await this.core.locateThread(principal, input.threadId)
			if (located.isErr()) return Result.err(located.error)
			if (!this.core.can(principal, 'post.create', located.value.resource)) {
				return Result.err(failure('forbidden', 'permission.denied'))
			}
		}

		const [row] = await this.database.transaction((tx) =>
			tx
				.insert(scheduledPosts)
				.values({
					authorId: userId,
					kind: input.kind,
					anonymous: input.anonymous ?? false,
					categoryId: input.categoryId ?? null,
					threadId: input.threadId ?? null,
					title: input.title?.trim() ?? null,
					body: input.body,
					scheduledAt: parsedDate.date,
				})
				.returning(),
		)
		if (!row) throw new Error('Scheduled post insert returned no row')
		return Result.ok(this.toScheduledDto(row))
	}

	async listMine(principal: Principal): Promise<ForumResult<Static<typeof ScheduledListDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const rows = await this.database.read((db) =>
			db
				.select()
				.from(scheduledPosts)
				.where(eq(scheduledPosts.authorId, userId))
				.orderBy(desc(scheduledPosts.createdAt))
				.limit(50),
		)
		return Result.ok({ items: rows.map((r) => this.toScheduledDto(r)) })
	}

	async cancelScheduled(
		principal: Principal,
		id: string,
	): Promise<ForumResult<Static<typeof CancelOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!isEntityId(id)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'scheduled_post' }))
		}
		const [row] = await this.database.read((db) =>
			db.select().from(scheduledPosts).where(eq(scheduledPosts.id, id)),
		)
		if (!row) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'scheduled_post' }))
		}
		if (row.authorId !== userId && !principal.roles.includes('admin')) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		if (row.status !== 'pending') {
			return Result.ok({ id, cancelled: false })
		}
		const [cancelled] = await this.database.transaction((tx) =>
			tx
				.update(scheduledPosts)
				.set({ status: 'cancelled' })
				.where(and(eq(scheduledPosts.id, id), eq(scheduledPosts.status, 'pending')))
				.returning({ id: scheduledPosts.id }),
		)
		return Result.ok({ id, cancelled: Boolean(cancelled) })
	}

	async createCapsule(
		principal: Principal,
		input: Static<typeof CreateCapsuleInput>,
	): Promise<ForumResult<Static<typeof CreateCapsuleOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const parsedDate = parseFutureDate(input.unlockAt, Date.now(), this.config.maxScheduleDays)
		if (!parsedDate.ok) return Result.err(parsedDate.error)
		const cats = await this.core.listCategories(principal)
		const cat = cats.find((c) => c.id === input.categoryId)
		if (!cat) return Result.err(failure('not_found', 'entity.not_found', { entity: 'category' }))

		const unlockIso = parsedDate.date.toISOString()
		const created = await this.core.createThread(principal, {
			categoryId: cat.id,
			title: input.title,
			anonymous: input.anonymous,
			body: '此内容已封存为时间胶囊，到期后自动解封。',
		})
		if (created.isErr()) return Result.err(created.error)
		const openingPostId = await this.core.openingPostIdOf(created.value.id)
		if (!openingPostId) throw new Error('Created capsule thread missing opening post')

		await this.database.transaction((tx) =>
			tx.insert(timeCapsules).values({
				postId: openingPostId,
				threadId: created.value.id,
				authorId: userId,
				sealedBody: input.body,
				unlockAt: parsedDate.date,
			}),
		)
		this.lockedCapsulePosts.add(openingPostId)

		return Result.ok({
			threadId: created.value.id,
			threadRef: created.value.ref,
			postId: openingPostId,
			categorySlug: cat.slug,
			unlockAt: unlockIso,
		})
	}

	async setSubscription(
		principal: Principal,
		postId: string,
		subscribe: boolean,
	): Promise<ForumResult<Static<typeof SubscribeOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.core.locatePost(principal, postId)
		if (located.isErr()) return Result.err(located.error)
		const [capsule] = await this.database.read((db) =>
			db.select().from(timeCapsules).where(eq(timeCapsules.postId, located.value.postId)),
		)
		if (!capsule) return Result.err(failure('not_found', 'entity.not_found', { entity: 'capsule' }))

		await this.database.transaction(async (tx) => {
			if (subscribe) {
				await tx
					.insert(capsuleSubscribers)
					.values({ postId: located.value.postId, userId })
					.onConflictDoNothing()
			} else {
				await tx
					.delete(capsuleSubscribers)
					.where(
						and(
							eq(capsuleSubscribers.postId, located.value.postId),
							eq(capsuleSubscribers.userId, userId),
						),
					)
			}
		})
		const [cnt] = await this.database.read((db) =>
			db
				.select({ value: count() })
				.from(capsuleSubscribers)
				.where(eq(capsuleSubscribers.postId, located.value.postId)),
		)
		return Result.ok({
			postId: located.value.postId,
			subscribed: subscribe,
			subscriberCount: cnt?.value ?? 0,
		})
	}

	/** Processes due scheduled posts and expired sealed time capsules. */
	async tick(nowMs = Date.now()): Promise<Readonly<{ published: number; unlocked: number }>> {
		const now = new Date(nowMs)
		const claimable = or(
			eq(scheduledPosts.status, 'pending'),
			and(
				eq(scheduledPosts.status, 'publishing'),
				lte(scheduledPosts.claimedAt, new Date(nowMs - 5 * 60_000)),
			),
		)
		const [duePosts, dueCapsules] = await Promise.all([
			this.database.read((db) =>
				db
					.select()
					.from(scheduledPosts)
					.where(and(claimable, lte(scheduledPosts.scheduledAt, now)))
					.orderBy(asc(scheduledPosts.scheduledAt))
					.limit(20),
			),
			this.database.read((db) =>
				db
					.select()
					.from(timeCapsules)
					.where(and(isNull(timeCapsules.unlockedAt), lte(timeCapsules.unlockAt, now)))
					.orderBy(asc(timeCapsules.unlockAt))
					.limit(20),
			),
		])

		const published = await duePosts.reduce<Promise<number>>(
			(chain, row) =>
				chain.then(async (countSoFar) =>
					(await this.publishOne(row, now)) ? countSoFar + 1 : countSoFar,
				),
			Promise.resolve(0),
		)

		const unlocked = await dueCapsules.reduce<Promise<number>>(
			(chain, row) =>
				chain.then(async (countSoFar) =>
					(await this.unlockOne(row, now)) ? countSoFar + 1 : countSoFar,
				),
			Promise.resolve(0),
		)

		return { published, unlocked }
	}

	private async publishOne(row: typeof scheduledPosts.$inferSelect, now: Date): Promise<boolean> {
		const [claimed] = await this.database.transaction((tx) =>
			tx
				.update(scheduledPosts)
				.set({ status: 'publishing', claimedAt: now })
				.where(
					and(
						eq(scheduledPosts.id, row.id),
						row.status === 'pending'
							? eq(scheduledPosts.status, 'pending')
							: and(
									eq(scheduledPosts.status, 'publishing'),
									eq(scheduledPosts.claimedAt, row.claimedAt ?? new Date(0)),
								),
					),
				)
				.returning({ id: scheduledPosts.id }),
		)
		if (!claimed) return false
		const ownedClaim = and(
			eq(scheduledPosts.id, row.id),
			eq(scheduledPosts.status, 'publishing'),
			eq(scheduledPosts.claimedAt, now),
		)
		try {
			const prior = await this.core.scheduledPublication(row.id, row.kind)
			const result = prior ? Result.ok(prior) : await this.publishScheduled(row)
			if (result.isErr()) {
				await this.database.transaction((tx) =>
					tx
						.update(scheduledPosts)
						.set({ status: 'failed', error: result.error.message.slice(0, 500) })
						.where(ownedClaim),
				)
				return false
			}
			const [completed] = await this.database.transaction((tx) =>
				tx
					.update(scheduledPosts)
					.set({
						status: 'published',
						publishedAt: now,
						publishedThreadId: result.value.threadId,
						publishedPostId: result.value.postId,
					})
					.where(ownedClaim)
					.returning({ id: scheduledPosts.id }),
			)
			return Boolean(completed)
		} catch (error) {
			this.ctx.logger.error('scheduled publication will be reconciled after its claim expires', {
				error,
				id: row.id,
			})
			return false
		}
	}

	private async publishScheduled(
		row: typeof scheduledPosts.$inferSelect,
	): Promise<ForumResult<{ threadId: string; postId: string | null }>> {
		const author = await this.core.principalOf(row.authorId)
		if (row.kind === 'thread' && row.categoryId) {
			const res = await this.core.createThread(
				author,
				{
					categoryId: row.categoryId,
					title: row.title ?? '',
					body: row.body,
					anonymous: row.anonymous,
				},
				row.id,
			)
			if (res.isErr()) return Result.err(res.error)
			return Result.ok({
				threadId: res.value.id,
				postId: await this.core.openingPostIdOf(res.value.id),
			})
		}
		if (row.kind === 'post' && row.threadId) {
			const res = await this.core.createPost(
				author,
				{ threadId: row.threadId, body: row.body },
				row.id,
			)
			if (res.isErr()) return Result.err(res.error)
			return Result.ok({ threadId: res.value.threadId, postId: res.value.id })
		}
		return Result.err(failure('invalid', 'request.invalid'))
	}

	private async unlockOne(row: typeof timeCapsules.$inferSelect, now: Date): Promise<boolean> {
		this.unlockingPostId = row.postId
		try {
			const author = await this.core.principalOf(row.authorId)
			const updated = await this.core.updatePost(author, row.postId, { body: row.sealedBody })
			if (updated.isErr()) {
				this.ctx.logger.warn('failed to unlock capsule post', {
					postId: row.postId,
					error: updated.error,
				})
				return false
			}
			await this.database.transaction((tx) =>
				tx.update(timeCapsules).set({ unlockedAt: now }).where(eq(timeCapsules.postId, row.postId)),
			)
			this.lockedCapsulePosts.delete(row.postId)

			const [snap, subs] = await Promise.all([
				this.core.postSnapshot(row.postId),
				this.database.read((db) =>
					db
						.select({ userId: capsuleSubscribers.userId })
						.from(capsuleSubscribers)
						.where(eq(capsuleSubscribers.postId, row.postId)),
				),
			])
			const recipients = new Set<string>([row.authorId, ...subs.map((s) => s.userId)])
			const path = snap ? `/t/${snap.threadRef}` : '/'
			const title = snap?.threadTitle ?? ''
			await Promise.all(
				[...recipients].map((recipientId) =>
					this.core
						.deliverNotification({
							id: noticeIdFor(row.postId, recipientId),
							recipientId,
							kind: 'capsule.unlocked',
							...noticeFields(noticeDetail('notice.capsule_unlocked', { title })),
							path,
							threadId: row.threadId,
							postId: row.postId,
							createdAt: now.toISOString(),
						})
						.catch(() => undefined),
				),
			)
			return true
		} finally {
			this.unlockingPostId = null
		}
	}

	private toScheduledDto(row: typeof scheduledPosts.$inferSelect): Static<typeof ScheduledPostDto> {
		return {
			id: row.id,
			kind: row.kind,
			categoryId: row.categoryId,
			threadId: row.threadId,
			title: row.title,
			body: row.body,
			scheduledAt: row.scheduledAt.toISOString(),
			status: row.status,
			publishedThreadId: row.publishedThreadId,
			publishedPostId: row.publishedPostId,
			error: row.error,
		}
	}
}

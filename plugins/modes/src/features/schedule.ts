import { AsyncLocalStorage } from 'node:async_hooks'
import type { ForumResult, PostAfterWriteEvent, PostBeforeWriteEvent } from '@pluxum/core'
import {
	failure,
	isEntityId,
	noticeDetail,
	noticeFields,
	validatePostBody,
	validateThreadTitle,
	type ForumError,
	type NoticeDetail,
	type Principal,
} from '@pluxum/domain'
import { deterministicUuid } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, asc, count, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { capsuleSubscribers, scheduledPosts, timeCapsules } from '../database.ts'
import { Feature } from './feature.ts'

export const SCHEDULE_EXT_ID = 'forum-schedule'
export const SCHEDULE_HOOK_ID = 'forum-schedule.guard'
export const SCHEDULE_POLICY_ID = 'forum-schedule.unlock'

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000

/** Posts a member may have waiting in the queue at once. */
export const SCHEDULE_PENDING_MAX = 20
/** Failed attempts after which a capsule or a scheduled post is given up on. */
export const SCHEDULE_ATTEMPTS_MAX = 5

const CREATE_RATE = { limit: 30, windowSeconds: 600 } as const

export const SCHEDULE_PERMISSION_NODES = Object.freeze([
	{
		node: 'schedule.manage',
		label: '管理定时发布',
		description: '取消他人排队中的定时内容',
		default: 'admin' as const,
		contextual: false,
	},
])

export const ForumScheduleConfig = z.object({
	maxScheduleDays: z
		.number()
		.int()
		.min(1)
		.max(365)
		.default(365)
		.meta({ title: '最大提前定时天数' }),
})
export type ForumScheduleConfig = z.infer<typeof ForumScheduleConfig>

export type CapsuleExt = Readonly<{
	unlockAt: string
	unlocked: boolean
	subscriberCount: number
	subscribed: boolean
	/** The capsule could not be opened and will not be retried. */
	failed?: true
	/** The sealed text of a failed capsule, for its author alone. */
	sealedBody?: string
}>

const CreateScheduleInput = z.object({
	anonymous: z.boolean().optional(),
	kind: z.enum(['thread', 'post']),
	categoryId: z.string().max(64).optional(),
	threadId: z.string().max(64).optional(),
	title: z.string().min(1).max(200).optional(),
	body: z.string().min(1).max(40_000),
	scheduledAt: z.string().max(64),
})

const ScheduledPostDto = z.object({
	id: z.string(),
	kind: z.string(),
	categoryId: z.string().nullable(),
	threadId: z.string().nullable(),
	title: z.string().nullable(),
	body: z.string(),
	scheduledAt: z.string(),
	status: z.string(),
	publishedThreadId: z.string().nullable(),
	publishedPostId: z.string().nullable(),
	/** Why the last attempt failed, worded by its key where there is one. */
	error: z
		.object({
			message: z.string(),
			key: z.string().optional(),
			params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
		})
		.nullable(),
})

const ScheduledListDto = z.object({
	items: z.array(ScheduledPostDto),
})

const CancelInput = z.object({ id: z.string().max(64) })
const CancelOutput = z.object({ id: z.string(), cancelled: z.boolean() })

const CreateCapsuleInput = z.object({
	anonymous: z.boolean().optional(),
	categoryId: z.string().max(64),
	title: z.string().min(1).max(200),
	body: z.string().min(1).max(40_000),
	unlockAt: z.string().max(64),
})

const CreateCapsuleOutput = z.object({
	threadId: z.string(),
	threadRef: z.string(),
	postId: z.string(),
	categorySlug: z.string(),
	unlockAt: z.string(),
})

const PostRefInput = z.object({ postId: z.string().max(64) })
const SubscribeOutput = z.object({
	postId: z.string(),
	subscribed: z.boolean(),
	subscriberCount: z.number().int().min(0),
})
const EmptyInput = z.object({})

function parseFutureDate(iso: string, nowMs: number, maxDays: number) {
	const d = new Date(iso)
	if (Number.isNaN(d.getTime())) {
		return { ok: false as const, error: failure('invalid', 'request.invalid') }
	}
	if (d.getTime() <= nowMs) {
		return { ok: false as const, error: failure('invalid', 'schedule.in_past') }
	}
	if (d.getTime() > nowMs + maxDays * DAY_MS) {
		return { ok: false as const, error: failure('invalid', 'schedule.too_far', { days: maxDays }) }
	}
	return { ok: true as const, date: d }
}

function storedError(value: string | null): z.infer<typeof ScheduledPostDto>['error'] {
	if (value === null) return null
	try {
		const parsed = ScheduledPostDto.shape.error.safeParse(JSON.parse(value))
		if (parsed.success) return parsed.data
	} catch {
		// Rows written as plain text.
	}
	return { message: value }
}

function errorColumn(error: ForumError): string {
	return JSON.stringify({ message: error.message, key: error.key, params: error.params })
}

/** Refusals that say nothing about the content: the same write may well pass later. */
function isTransient(error: ForumError): boolean {
	return error.code === 'rate_limited' || error.code === 'unavailable'
}

/** 1, 2, 4, 8 minutes after the first, second, third and fourth failure. */
function retryAt(now: Date, attempts: number): Date {
	return new Date(now.getTime() + MINUTE_MS * 2 ** (attempts - 1))
}

function noticeIdFor(postId: string, userId: string): string {
	return deterministicUuid(`capsule:${postId}:${userId}`)
}

async function countSequential<T>(
	items: readonly T[],
	run: (item: T) => Promise<boolean>,
): Promise<number> {
	return items.reduce<Promise<number>>(
		(chain, item) => chain.then(async (n) => ((await run(item)) ? n + 1 : n)),
		Promise.resolve(0),
	)
}

/**
 * Scheduled publishing and sealed time capsules (定时发帖 / 时间胶囊).
 * Keeps sealed capsule content strictly out of public APIs until `unlockAt` arrives, then
 * unseals the opening post body and notifies subscribers.
 */
export class ScheduleFeature extends Feature {
	private get config(): ForumScheduleConfig {
		return this.host.config.schedule
	}
	private readonly lockedCapsulePosts = new Set<string>()
	/** Set around the one edit that opens a capsule, so no other request gets through with it. */
	private readonly unsealing = new AsyncLocalStorage<{
		readonly postId: string
		readonly authorId: string
		active: boolean
	}>()

	override async start(): Promise<void> {
		const locked = await this.db
			.select({ postId: timeCapsules.postId })
			.from(timeCapsules)
			.where(and(isNull(timeCapsules.unlockedAt), isNull(timeCapsules.failedAt)))
		for (const row of locked) this.lockedCapsulePosts.add(row.postId)

		this.forum.registerPermissions({
			id: SCHEDULE_EXT_ID,
			label: '定时发布',
			nodes: SCHEDULE_PERMISSION_NODES,
		})
		this.forum.registerPermissionPolicy({
			id: SCHEDULE_POLICY_ID,
			evaluate: ({ principal, action, resource }) => {
				const unseal = this.unsealing.getStore()
				return unseal?.active === true &&
					action === 'post.edit' &&
					resource.postId === unseal.postId &&
					principal.userId === unseal.authorId
					? 'allow'
					: 'abstain'
			},
		})
		this.forum.registerPostHook({
			id: SCHEDULE_HOOK_ID,
			beforeWrite: (event) => this.beforePostWrite(event),
			afterWrite: (event) => this.onPostDeleted(event),
		})
		this.forum.registerUserRemoval({
			id: `${SCHEDULE_EXT_ID}.removal`,
			remove: async ({ userId, ghostId }) => {
				await this.db.transaction(async (tx) => {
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
		})
		this.forum.registerEntityExtension({
			id: SCHEDULE_EXT_ID,
			entity: 'post',
			load: (postIds, viewer) => this.postExt(postIds, viewer),
		})
		this.forum.registerEntityExtension({
			id: SCHEDULE_EXT_ID,
			entity: 'thread',
			load: (threadIds, viewer) => this.threadExt(threadIds, viewer),
		})
		this.forum.registerUiSlots({
			id: SCHEDULE_EXT_ID,
			slots: ['composer.toolbar', 'thread.badges', 'post.footer', 'user.profile.tabs'],
		})

		this.api.registerExtAction({
			extId: SCHEDULE_EXT_ID,
			action: 'create',
			method: 'POST',
			login: true,
			rate: CREATE_RATE,
			input: CreateScheduleInput,
			output: ScheduledPostDto,
			handle: ({ principal, input }) => this.createScheduled(principal, input),
		})
		this.api.registerExtAction({
			extId: SCHEDULE_EXT_ID,
			action: 'mine',
			method: 'GET',
			login: true,
			input: EmptyInput,
			output: ScheduledListDto,
			handle: ({ principal }) => this.listMine(principal),
		})
		this.api.registerExtAction({
			extId: SCHEDULE_EXT_ID,
			action: 'cancel',
			method: 'POST',
			login: true,
			input: CancelInput,
			output: CancelOutput,
			handle: ({ principal, input }) => this.cancelScheduled(principal, input.id),
		})
		this.api.registerExtAction({
			extId: SCHEDULE_EXT_ID,
			action: 'create-capsule',
			method: 'POST',
			login: true,
			rate: CREATE_RATE,
			input: CreateCapsuleInput,
			output: CreateCapsuleOutput,
			handle: ({ principal, input }) => this.createCapsule(principal, input),
		})
		this.api.registerExtAction({
			extId: SCHEDULE_EXT_ID,
			action: 'subscribe',
			method: 'POST',
			login: true,
			input: PostRefInput,
			output: SubscribeOutput,
			handle: ({ principal, input }) => this.setSubscription(principal, input.postId, true),
		})
		this.api.registerExtAction({
			extId: SCHEDULE_EXT_ID,
			action: 'unsubscribe',
			method: 'POST',
			login: true,
			input: PostRefInput,
			output: SubscribeOutput,
			handle: ({ principal, input }) => this.setSubscription(principal, input.postId, false),
		})

		await this.jobs.every('1m', 'schedule-tick', async () => {
			await this.tick()
		})
		this.onDispose(() => {
			this.lockedCapsulePosts.clear()
		})
	}

	private beforePostWrite(event: PostBeforeWriteEvent) {
		if (event.kind !== 'post.update') return undefined
		if (!this.lockedCapsulePosts.has(event.postId)) return undefined
		const unseal = this.unsealing.getStore()
		if (unseal?.active === true && unseal.postId === event.postId) return undefined
		return failure('forbidden', 'capsule.locked_edit')
	}

	private async onPostDeleted(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind === 'thread.deleted') {
			const removed = await this.db.transaction(async (tx) => {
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

	private async postExt(
		postIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, CapsuleExt>> {
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const [rows, counts, mine] = await Promise.all([
			this.db
				.select({
					postId: timeCapsules.postId,
					unlockAt: timeCapsules.unlockAt,
					unlockedAt: timeCapsules.unlockedAt,
					failedAt: timeCapsules.failedAt,
					authorId: timeCapsules.authorId,
					sealedBody: timeCapsules.sealedBody,
				})
				.from(timeCapsules)
				.where(inArray(timeCapsules.postId, ids)),
			this.db
				.select({ postId: capsuleSubscribers.postId, value: sql<number>`count(*)::int` })
				.from(capsuleSubscribers)
				.where(inArray(capsuleSubscribers.postId, ids))
				.groupBy(capsuleSubscribers.postId),
			viewer.userId === null
				? Promise.resolve([])
				: this.db
						.select({ postId: capsuleSubscribers.postId })
						.from(capsuleSubscribers)
						.where(
							and(
								inArray(capsuleSubscribers.postId, ids),
								eq(capsuleSubscribers.userId, viewer.userId),
							),
						),
		])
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
					...(r.failedAt === null ? {} : { failed: true as const }),
					...(r.failedAt !== null && r.authorId === viewer.userId
						? { sealedBody: r.sealedBody }
						: {}),
				},
			]),
		)
	}

	private async threadExt(
		threadIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, CapsuleExt>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.db
			.select({
				postId: timeCapsules.postId,
				threadId: timeCapsules.threadId,
				unlockAt: timeCapsules.unlockAt,
				unlockedAt: timeCapsules.unlockedAt,
			})
			.from(timeCapsules)
			.where(inArray(timeCapsules.threadId, ids))
		if (rows.length === 0) return new Map()
		const postMap = await this.postExt(
			rows.map((r) => r.postId),
			viewer,
		)
		const out = new Map<string, CapsuleExt>()
		for (const r of rows) {
			const ext = postMap.get(r.postId)
			if (!ext) continue
			const { sealedBody: _, ...shared } = ext
			out.set(r.threadId, shared)
		}
		return out
	}

	/**
	 * Holds text kept for later to what posting it now would: length, title, banned words, link
	 * rules and the poster's limits. Publishing checks again against the rules of that moment.
	 */
	private async checkContent(
		principal: Principal,
		text: Readonly<{
			categoryId: string
			threadId: string
			note: boolean
			/** Null for a reply. */
			title: string | null
			body: string
		}>,
	): Promise<ForumResult<Readonly<{ title: string; body: string }>>> {
		let title = ''
		if (text.title !== null) {
			if (text.note) {
				if (text.title.trim() !== '') {
					return Result.err(failure('invalid', 'thread.note_no_title'))
				}
			} else {
				const checked = validateThreadTitle(text.title)
				if (!checked.ok) return Result.err({ code: 'invalid', ...checked.error })
				title = checked.value
			}
		}
		const body = validatePostBody(
			text.body,
			text.note && text.title !== null ? this.forum.noteBodyMax() : undefined,
		)
		if (!body.ok) return Result.err({ code: 'invalid', ...body.error })
		const screened = await this.forum.screenText(principal, {
			body: title === '' ? body.value : `${title}\n${body.value}`,
			categoryId: text.categoryId,
			threadId: text.threadId,
		})
		return screened.isErr() ? Result.err(screened.error) : Result.ok({ title, body: body.value })
	}

	private async createScheduled(
		principal: Principal,
		input: z.infer<typeof CreateScheduleInput>,
	): Promise<ForumResult<z.infer<typeof ScheduledPostDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const parsedDate = parseFutureDate(input.scheduledAt, Date.now(), this.config.maxScheduleDays)
		if (!parsedDate.ok) return Result.err(parsedDate.error)

		let target: Readonly<{ categoryId: string; threadId: string; note: boolean }>
		if (input.kind === 'thread') {
			const cats = await this.forum.listCategories(principal)
			const cat = cats.find((c) => c.id === input.categoryId)
			if (!cat) return Result.err(failure('not_found', 'entity.not_found', { entity: 'category' }))
			if (!cat.can.createThread) return Result.err(failure('forbidden', 'permission.denied'))
			target = { categoryId: cat.id, threadId: '', note: cat.kind === 'stream' }
		} else {
			if (!input.threadId) {
				return Result.err(failure('not_found', 'entity.not_found', { entity: 'thread' }))
			}
			const located = await this.forum.locateThread(principal, input.threadId)
			if (located.isErr()) return Result.err(located.error)
			const { categoryId } = located.value.resource
			if (!categoryId || !this.forum.can(principal, 'post.create', located.value.resource)) {
				return Result.err(failure('forbidden', 'permission.denied'))
			}
			target = { categoryId, threadId: located.value.threadId, note: false }
		}
		const content = await this.checkContent(principal, {
			...target,
			title: input.kind === 'thread' ? (input.title ?? '') : null,
			body: input.body,
		})
		if (content.isErr()) return Result.err(content.error)

		const row = await this.db.transaction(async (tx) => {
			// One member's requests queue one at a time, so the count below holds.
			await tx.execute(
				sql`select pg_advisory_xact_lock(hashtextextended(${`${SCHEDULE_EXT_ID}:${userId}`}, 0))`,
			)
			const [queued] = await tx
				.select({ value: count() })
				.from(scheduledPosts)
				.where(
					and(
						eq(scheduledPosts.authorId, userId),
						inArray(scheduledPosts.status, ['pending', 'publishing']),
					),
				)
			if ((queued?.value ?? 0) >= SCHEDULE_PENDING_MAX) return null
			const [inserted] = await tx
				.insert(scheduledPosts)
				.values({
					authorId: userId,
					kind: input.kind,
					anonymous: input.anonymous ?? false,
					categoryId: input.kind === 'thread' ? target.categoryId : null,
					threadId: input.kind === 'post' ? target.threadId : null,
					title: content.value.title === '' ? null : content.value.title,
					body: content.value.body,
					scheduledAt: parsedDate.date,
				})
				.returning()
			if (!inserted) throw new Error('Scheduled post insert returned no row')
			return inserted
		})
		if (row === null) {
			return Result.err(
				failure('conflict', 'quota.reached', { what: 'scheduled', max: SCHEDULE_PENDING_MAX }),
			)
		}
		return Result.ok(this.toScheduledDto(row))
	}

	private async listMine(
		principal: Principal,
	): Promise<ForumResult<z.infer<typeof ScheduledListDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const rows = await this.db
			.select()
			.from(scheduledPosts)
			.where(eq(scheduledPosts.authorId, userId))
			// What is still waiting or needs the author comes first, so the limit never hides it.
			.orderBy(
				sql`${scheduledPosts.status} in ('published', 'cancelled')`,
				desc(scheduledPosts.createdAt),
			)
			.limit(50)
		return Result.ok({ items: rows.map((r) => this.toScheduledDto(r)) })
	}

	/** Takes a waiting or failed post off the queue. */
	private async cancelScheduled(
		principal: Principal,
		id: string,
	): Promise<ForumResult<z.infer<typeof CancelOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const [row] = isEntityId(id)
			? await this.db.select().from(scheduledPosts).where(eq(scheduledPosts.id, id))
			: []
		if (!row) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'scheduled_post' }))
		}
		if (row.authorId !== userId && !this.forum.can(principal, 'schedule.manage', {})) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		const [cancelled] = await this.db
			.update(scheduledPosts)
			.set({ status: 'cancelled' })
			.where(and(eq(scheduledPosts.id, id), inArray(scheduledPosts.status, ['pending', 'failed'])))
			.returning({ id: scheduledPosts.id })
		return Result.ok({ id, cancelled: Boolean(cancelled) })
	}

	private async createCapsule(
		principal: Principal,
		input: z.infer<typeof CreateCapsuleInput>,
	): Promise<ForumResult<z.infer<typeof CreateCapsuleOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const parsedDate = parseFutureDate(input.unlockAt, Date.now(), this.config.maxScheduleDays)
		if (!parsedDate.ok) return Result.err(parsedDate.error)
		const cats = await this.forum.listCategories(principal)
		const cat = cats.find((c) => c.id === input.categoryId)
		if (!cat) return Result.err(failure('not_found', 'entity.not_found', { entity: 'category' }))
		if (!cat.can.createThread) return Result.err(failure('forbidden', 'permission.denied'))
		const content = await this.checkContent(principal, {
			categoryId: cat.id,
			threadId: '',
			note: cat.kind === 'stream',
			title: input.title,
			body: input.body,
		})
		if (content.isErr()) return Result.err(content.error)

		const unlockIso = parsedDate.date.toISOString()
		const created = await this.forum.createThread(principal, {
			categoryId: cat.id,
			title: input.title,
			anonymous: input.anonymous,
			body: '此内容已封存为时间胶囊，到期后自动解封。',
		})
		if (created.isErr()) return Result.err(created.error)
		let openingPostId: string
		try {
			const found = await this.forum.openingPostIdOf(created.value.id)
			if (!found) throw new Error('Created capsule thread missing opening post')
			openingPostId = found
			await this.db.insert(timeCapsules).values({
				postId: openingPostId,
				threadId: created.value.id,
				authorId: userId,
				sealedBody: content.value.body,
				unlockAt: parsedDate.date,
			})
		} catch (error) {
			// A topic promising a capsule that does not exist must not stay.
			await this.forum.deleteThread(principal, created.value.id)
			throw error
		}
		this.lockedCapsulePosts.add(openingPostId)

		return Result.ok({
			threadId: created.value.id,
			threadRef: created.value.ref,
			postId: openingPostId,
			categorySlug: cat.slug,
			unlockAt: unlockIso,
		})
	}

	private async setSubscription(
		principal: Principal,
		postId: string,
		subscribe: boolean,
	): Promise<ForumResult<z.infer<typeof SubscribeOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locatePost(principal, postId)
		if (located.isErr()) return Result.err(located.error)
		const [capsule] = await this.db
			.select()
			.from(timeCapsules)
			.where(eq(timeCapsules.postId, located.value.postId))
		if (!capsule) return Result.err(failure('not_found', 'entity.not_found', { entity: 'capsule' }))

		if (subscribe) {
			await this.db
				.insert(capsuleSubscribers)
				.values({ postId: located.value.postId, userId })
				.onConflictDoNothing()
		} else {
			await this.db
				.delete(capsuleSubscribers)
				.where(
					and(
						eq(capsuleSubscribers.postId, located.value.postId),
						eq(capsuleSubscribers.userId, userId),
					),
				)
		}
		const [cnt] = await this.db
			.select({ value: count() })
			.from(capsuleSubscribers)
			.where(eq(capsuleSubscribers.postId, located.value.postId))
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
				lte(scheduledPosts.claimedAt, new Date(nowMs - 5 * MINUTE_MS)),
			),
		)
		const [duePosts, dueCapsules] = await Promise.all([
			this.db
				.select()
				.from(scheduledPosts)
				.where(
					and(
						claimable,
						lte(scheduledPosts.scheduledAt, now),
						or(isNull(scheduledPosts.nextAttemptAt), lte(scheduledPosts.nextAttemptAt, now)),
					),
				)
				.orderBy(asc(scheduledPosts.scheduledAt))
				.limit(20),
			this.db
				.select()
				.from(timeCapsules)
				.where(
					and(
						isNull(timeCapsules.unlockedAt),
						isNull(timeCapsules.failedAt),
						lte(timeCapsules.unlockAt, now),
						or(isNull(timeCapsules.nextAttemptAt), lte(timeCapsules.nextAttemptAt, now)),
					),
				)
				.orderBy(asc(timeCapsules.unlockAt))
				.limit(20),
		])

		const published = await countSequential(duePosts, (row) => this.publishOne(row, now))
		const unlocked = await countSequential(dueCapsules, (row) => this.unlockOne(row, now))

		return { published, unlocked }
	}

	private async publishOne(row: typeof scheduledPosts.$inferSelect, now: Date): Promise<boolean> {
		const [claimed] = await this.db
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
			.returning({ id: scheduledPosts.id })
		if (!claimed) return false
		const ownedClaim = and(
			eq(scheduledPosts.id, row.id),
			eq(scheduledPosts.status, 'publishing'),
			eq(scheduledPosts.claimedAt, now),
		)
		try {
			const prior = await this.forum.scheduledPublication(row.id, row.kind)
			const result = prior ? Result.ok(prior) : await this.publishScheduled(row)
			if (result.isErr()) {
				await this.publicationRefused(row, result.error, now)
				return false
			}
			const [completed] = await this.db
				.update(scheduledPosts)
				.set({
					status: 'published',
					publishedAt: now,
					publishedThreadId: result.value.threadId,
					publishedPostId: result.value.postId,
					error: null,
				})
				.where(ownedClaim)
				.returning({ id: scheduledPosts.id })
			return Boolean(completed)
		} catch (error) {
			this.log.error('scheduled publication will be reconciled after its claim expires', {
				error,
				id: row.id,
			})
			return false
		}
	}

	/** Puts a refused publication back in the queue, or gives it up and tells its author. */
	private async publicationRefused(
		row: typeof scheduledPosts.$inferSelect,
		error: ForumError,
		now: Date,
	): Promise<void> {
		const ownedClaim = and(
			eq(scheduledPosts.id, row.id),
			eq(scheduledPosts.status, 'publishing'),
			eq(scheduledPosts.claimedAt, now),
		)
		if (isTransient(error)) {
			// A rate limit says when it lifts; waiting for it is not a failed attempt.
			const seconds = error.params?.['seconds']
			const wait = typeof seconds === 'number' ? seconds * 1000 : 5 * MINUTE_MS
			await this.db
				.update(scheduledPosts)
				.set({
					status: 'pending',
					nextAttemptAt: new Date(now.getTime() + wait),
					error: errorColumn(error),
				})
				.where(ownedClaim)
			return
		}
		await this.db
			.update(scheduledPosts)
			.set({ status: 'failed', error: errorColumn(error) })
			.where(ownedClaim)
		const author = await this.forum.getUser(row.authorId)
		if (author.isErr()) return
		// No thread ID: losing sight of the thread may be why it failed, and the notice must arrive.
		await this.forum.deliverNotification({
			id: deterministicUuid(`schedule:${row.id}`),
			recipientId: row.authorId,
			kind: 'schedule.failed',
			...noticeFields(noticeDetail('notice.schedule_failed', { title: row.title ?? '' })),
			path: `/u/${author.value.handle}?tab=settings&section=schedule`,
			createdAt: now.toISOString(),
		})
	}

	private async publishScheduled(
		row: typeof scheduledPosts.$inferSelect,
	): Promise<ForumResult<{ threadId: string; postId: string | null }>> {
		const author = await this.forum.principalOf(row.authorId)
		if (row.kind === 'thread' && row.categoryId) {
			const res = await this.forum.createThread(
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
				postId: await this.forum.openingPostIdOf(res.value.id),
			})
		}
		if (row.kind === 'post' && row.threadId) {
			const res = await this.forum.createPost(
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
		let refused: unknown
		try {
			const author = await this.forum.principalOf(row.authorId)
			const unseal = { postId: row.postId, authorId: row.authorId, active: true }
			const updated = await this.unsealing.run(unseal, async () => {
				try {
					return await this.forum.updatePost(author, row.postId, { body: row.sealedBody })
				} finally {
					// Anything the edit left running inherits the store, not the permission.
					unseal.active = false
				}
			})
			if (updated.isErr()) refused = updated.error
		} catch (error) {
			refused = error
		}
		if (refused !== undefined) {
			await this.unlockFailed(row, refused, now)
			return false
		}
		await this.db
			.update(timeCapsules)
			.set({ unlockedAt: now, error: null })
			.where(eq(timeCapsules.postId, row.postId))
		this.lockedCapsulePosts.delete(row.postId)

		const subs = await this.db
			.select({ userId: capsuleSubscribers.userId })
			.from(capsuleSubscribers)
			.where(eq(capsuleSubscribers.postId, row.postId))
		await this.notify(
			row,
			[row.authorId, ...subs.map((s) => s.userId)],
			'capsule.unlocked',
			(title) => noticeDetail('notice.capsule_unlocked', { title }),
			now,
		)
		return true
	}

	/** Backs off, and after the last attempt leaves the text to its author. */
	private async unlockFailed(
		row: typeof timeCapsules.$inferSelect,
		error: unknown,
		now: Date,
	): Promise<void> {
		this.log.warn('failed to unlock capsule post', { postId: row.postId, error })
		const attempts = row.attempts + 1
		const gaveUp = attempts >= SCHEDULE_ATTEMPTS_MAX
		await this.db
			.update(timeCapsules)
			.set({
				attempts,
				nextAttemptAt: gaveUp ? null : retryAt(now, attempts),
				failedAt: gaveUp ? now : null,
				error: error instanceof Error ? error.message.slice(0, 500) : JSON.stringify(error),
			})
			.where(eq(timeCapsules.postId, row.postId))
		if (!gaveUp) return
		this.lockedCapsulePosts.delete(row.postId)
		await this.notify(
			row,
			[row.authorId],
			'capsule.failed',
			(title) => noticeDetail('notice.capsule_failed', { title }),
			now,
		)
	}

	private async notify(
		capsule: Readonly<{ postId: string; threadId: string }>,
		recipientIds: readonly string[],
		kind: string,
		detail: (title: string) => NoticeDetail,
		now: Date,
	): Promise<void> {
		const snap = await this.forum.postSnapshot(capsule.postId)
		const notice = noticeFields(detail(snap?.threadTitle ?? ''))
		await Promise.all(
			[...new Set(recipientIds)].map((recipientId) =>
				this.forum
					.deliverNotification({
						id: noticeIdFor(capsule.postId, recipientId),
						recipientId,
						kind,
						...notice,
						path: snap ? `/t/${snap.threadRef}` : '/',
						threadId: capsule.threadId,
						postId: capsule.postId,
						createdAt: now.toISOString(),
					})
					.catch(() => undefined),
			),
		)
	}

	private toScheduledDto(
		row: typeof scheduledPosts.$inferSelect,
	): z.infer<typeof ScheduledPostDto> {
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
			error: storedError(row.error),
		}
	}
}

import { ACTIVITY_WAIT_MAX_MS, type ForumResult, type PostAfterWriteEvent } from '@pluxum/core'
import { failure, isEntityId, markdownExcerpt, type PostDto, type Principal } from '@pluxum/domain'
import { Result } from 'better-result'
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { liveThreads } from '../database.ts'
import { Feature } from './feature.ts'

export const LIVE_EXT_ID = 'forum-live'
export const LIVE_HOOK_ID = 'forum-live.stream'

export type ThreadLiveExt = Readonly<{
	status?: 'live' | 'ended'
	startedAt?: string
	endedAt?: string | null
	recapPostId?: string | null
	/** On an anonymous thread: the viewer is the author, though not shown as them. */
	canStart?: true
}>

const RECAP_HIGHLIGHTS = 5

const StartInput = z.object({ threadId: z.string().max(64) })
const LiveResultDto = z.object({
	threadId: z.string(),
	status: z.enum(['live', 'ended']),
	recapPostId: z.string().nullable(),
})

const StreamInput = z.object({
	threadId: z.string().max(64),
	afterFloor: z.string().max(12).optional(),
	wait: z.string().max(4).optional(),
})

const StreamPostDto = z.object({
	id: z.string(),
	number: z.number().int(),
	authorDisplayName: z.string(),
	bodyExcerpt: z.string(),
	createdAt: z.string(),
})

const StreamOutput = z.object({
	status: z.enum(['live', 'ended', 'off']),
	posts: z.array(StreamPostDto),
	recapPostId: z.string().nullable(),
})

/**
 * Live thread mode with real-time reply streaming and automatic end-of-session recap post (现场帖).
 * Wakes waiting clients via `forum.publishBus('live:' + threadId)` whenever a new reply lands.
 */
export class LiveFeature extends Feature {
	override start(): void {
		this.forum.registerUserRemoval({
			id: `${LIVE_EXT_ID}.removal`,
			remove: async ({ userId, ghostId }) => {
				await this.db
					.update(liveThreads)
					.set({ startedBy: ghostId })
					.where(eq(liveThreads.startedBy, userId))
			},
		})
		this.forum.registerEntityExtension({
			id: LIVE_EXT_ID,
			entity: 'thread',
			load: (threadIds, viewer) => this.threadExt(threadIds, viewer),
		})
		this.forum.registerUiSlots({
			id: LIVE_EXT_ID,
			slots: ['thread.badges', 'thread.header', 'post.actions', 'composer.toolbar'],
		})
		this.forum.registerPostHook({
			id: LIVE_HOOK_ID,
			afterWrite: (event) => this.onPostEvent(event),
		})
		this.api.registerExtAction({
			extId: LIVE_EXT_ID,
			action: 'start',
			method: 'POST',
			login: true,
			input: StartInput,
			output: LiveResultDto,
			handle: ({ principal, input }) => this.startLive(principal, input.threadId),
		})
		this.api.registerExtAction({
			extId: LIVE_EXT_ID,
			action: 'end',
			method: 'POST',
			login: true,
			input: StartInput,
			output: LiveResultDto,
			handle: ({ principal, input }) => this.endLive(principal, input.threadId),
		})
		this.api.registerExtAction({
			extId: LIVE_EXT_ID,
			action: 'stream',
			method: 'GET',
			login: false,
			input: StreamInput,
			output: StreamOutput,
			handle: ({ principal, input, signal }) =>
				this.stream(principal, input.threadId, {
					afterFloor: input.afterFloor,
					wait: input.wait,
					signal,
				}),
		})
	}

	private async threadExt(
		threadIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, ThreadLiveExt>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.db.select().from(liveThreads).where(inArray(liveThreads.threadId, ids))
		const out = new Map<string, ThreadLiveExt>(
			rows.map((row) => [
				row.threadId,
				{
					status: row.endedAt === null ? 'live' : 'ended',
					startedAt: row.startedAt.toISOString(),
					endedAt: row.endedAt ? row.endedAt.toISOString() : null,
					recapPostId: row.recapPostId,
				},
			]),
		)
		for (const id of await this.ownAnonymousThreads(ids, viewer)) {
			out.set(id, { ...out.get(id), canStart: true })
		}
		return out
	}

	private async canManageThread(principal: Principal, threadId: string): Promise<boolean> {
		if (principal.userId === null) return false
		const detail = await this.forum.getThread(principal, threadId, { page: 1, pageSize: 1 })
		if (detail.isErr()) return false
		return detail.value.can.moderate || (await this.starterOf(threadId)) === principal.userId
	}

	private async startLive(
		principal: Principal,
		threadRef: string,
	): Promise<ForumResult<z.infer<typeof LiveResultDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		if (!(await this.canManageThread(principal, located.value.threadId))) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}

		await this.db
			.insert(liveThreads)
			.values({ threadId: located.value.threadId, startedBy: userId })
			// A new session counts from now; starting one that is running changes nothing.
			.onConflictDoUpdate({
				target: liveThreads.threadId,
				set: { startedBy: userId, startedAt: new Date(), endedAt: null, recapPostId: null },
				setWhere: isNotNull(liveThreads.endedAt),
			})
		this.forum.publishBus([`live:${located.value.threadId}`])
		return Result.ok({ threadId: located.value.threadId, status: 'live', recapPostId: null })
	}

	private async endLive(
		principal: Principal,
		threadRef: string,
	): Promise<ForumResult<z.infer<typeof LiveResultDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		if (!(await this.canManageThread(principal, located.value.threadId))) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}

		const { threadId } = located.value
		// Whoever sets `endedAt` writes the recap, so two requests cannot both post one.
		const endedAt = new Date()
		const [claimed] = await this.db
			.update(liveThreads)
			.set({ endedAt })
			.where(and(eq(liveThreads.threadId, threadId), isNull(liveThreads.endedAt)))
			.returning({ startedAt: liveThreads.startedAt })
		if (!claimed) {
			const [existing] = await this.db
				.select()
				.from(liveThreads)
				.where(eq(liveThreads.threadId, threadId))
			if (!existing) {
				return Result.err(failure('not_found', 'entity.not_found', { entity: 'thread' }))
			}
			return Result.ok({ threadId, status: 'ended', recapPostId: existing.recapPostId })
		}
		const ownedClaim = and(eq(liveThreads.threadId, threadId), eq(liveThreads.endedAt, endedAt))

		const recap = await this.forum.createPost(principal, {
			threadId,
			body: await this.recapOf(principal, threadId, claimed.startedAt),
		})
		if (recap.isErr() && ['rate_limited', 'unavailable'].includes(recap.error.code)) {
			// Worth trying again: stay live rather than end without a recap.
			await this.db.update(liveThreads).set({ endedAt: null }).where(ownedClaim)
			return Result.err(recap.error)
		}
		const recapPostId = recap.isOk() ? recap.value.id : null
		await this.db.update(liveThreads).set({ recapPostId }).where(ownedClaim)
		this.forum.publishBus([`live:${threadId}`])
		return Result.ok({ threadId, status: 'ended', recapPostId })
	}

	/** Counts what was said since the session started and quotes the last few of it. */
	private async recapOf(principal: Principal, threadId: string, since: Date): Promise<string> {
		let count = 0
		const participants = new Set<string>()
		let latest: PostDto[] = []
		for (let after = 1; ;) {
			// oxlint-disable-next-line no-await-in-loop -- each page starts where the last ended.
			const page = await this.forum.listPostsSince(principal, threadId, after, 100)
			if (page.isErr()) break
			const said = page.value.filter((post) => Date.parse(post.createdAt) >= since.getTime())
			count += said.length
			for (const post of said) participants.add(post.author.id)
			latest = [...latest, ...said].slice(-RECAP_HIGHLIGHTS)
			const last = page.value.at(-1)
			if (!last || page.value.length < 100) break
			after = last.number
		}
		const highlights = latest.map(
			(p) => `- **${p.author.displayName}** (#${p.number}): ${markdownExcerpt(p.body, 80)}`,
		)
		return [
			'### 现场回顾纪要',
			'',
			`- 现场共产生 **${count}** 条发言，**${participants.size}** 位成员参与。`,
			...(highlights.length > 0 ? ['', '**近期发言摘录：**', ...highlights] : []),
		].join('\n')
	}

	private async stream(
		principal: Principal,
		threadRef: string,
		options: Readonly<{ afterFloor?: string; wait?: string; signal: AbortSignal }>,
	): Promise<ForumResult<z.infer<typeof StreamOutput>>> {
		const located = await this.forum.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		const after = Number.parseInt(options.afterFloor ?? '0', 10)
		const afterFloor = Number.isSafeInteger(after) && after >= 0 ? after : 0

		const readState = async () => {
			const [liveRow, postsRes] = await Promise.all([
				this.db.select().from(liveThreads).where(eq(liveThreads.threadId, located.value.threadId)),
				this.forum.listPostsSince(principal, located.value.threadId, afterFloor, 50),
			])
			const row = liveRow[0]
			const status: 'live' | 'ended' | 'off' = !row
				? 'off'
				: row.endedAt === null
					? 'live'
					: 'ended'
			const items = postsRes.isOk() ? postsRes.value : []
			return {
				status,
				recapPostId: row?.recapPostId ?? null,
				posts: items.map((p) => ({
					id: p.id,
					number: p.number,
					authorDisplayName: p.author.displayName,
					bodyExcerpt: markdownExcerpt(p.body, 90),
					createdAt: p.createdAt,
				})),
			}
		}

		if (options.wait !== '1') return Result.ok(await readState())
		// Listen before reading, so a reply landing in between still wakes this request.
		const unneeded = new AbortController()
		const woken = this.forum.waitBus(
			[`live:${located.value.threadId}`],
			ACTIVITY_WAIT_MAX_MS,
			AbortSignal.any([options.signal, unneeded.signal]),
		)
		const first = await readState()
		if (first.status !== 'live' || first.posts.length > 0) {
			unneeded.abort()
			return Result.ok(first)
		}
		await woken
		return Result.ok(await readState())
	}

	private async onPostEvent(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind === 'thread.deleted') {
			await this.db.delete(liveThreads).where(eq(liveThreads.threadId, event.threadId))
			this.forum.publishBus([`live:${event.threadId}`])
			return
		}
		if (event.kind === 'post.created') {
			const [row] = await this.db
				.select({ endedAt: liveThreads.endedAt })
				.from(liveThreads)
				.where(eq(liveThreads.threadId, event.threadId))
			if (row && row.endedAt === null) {
				this.forum.publishBus([`live:${event.threadId}`])
			}
		}
	}
}

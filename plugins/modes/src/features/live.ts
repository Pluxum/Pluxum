import { ACTIVITY_WAIT_MAX_MS, type ForumResult, type PostAfterWriteEvent } from '@pluxum/core'
import { failure, isEntityId, type Principal } from '@pluxum/domain'
import { Result } from 'better-result'
import { eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { liveThreads } from '../database.ts'
import { Feature } from './feature.ts'

export const LIVE_EXT_ID = 'forum-live'
export const LIVE_HOOK_ID = 'forum-live.stream'

export type ThreadLiveExt = Readonly<{
	status: 'live' | 'ended'
	startedAt: string
	endedAt: string | null
	recapPostId: string | null
}>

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

function excerptOf(text: string, max = 120): string {
	const cleaned = text.replaceAll(/\s+/gu, ' ').trim()
	const chars = Array.from(cleaned)
	return chars.length <= max ? cleaned : `${chars.slice(0, max).join('')}…`
}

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
			load: (threadIds) => this.threadExt(threadIds),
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

	private async threadExt(threadIds: readonly string[]): Promise<Map<string, ThreadLiveExt>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.db.select().from(liveThreads).where(inArray(liveThreads.threadId, ids))
		return new Map(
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
	}

	private async canManageThread(principal: Principal, threadId: string): Promise<boolean> {
		if (principal.userId === null) return false
		const detail = await this.forum.getThread(principal, threadId, { page: 1, pageSize: 1 })
		if (detail.isErr()) return false
		return detail.value.thread.author.id === principal.userId || detail.value.can.moderate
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
			.onConflictDoUpdate({
				target: liveThreads.threadId,
				set: { endedAt: null, recapPostId: null },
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

		const [existing] = await this.db
			.select()
			.from(liveThreads)
			.where(eq(liveThreads.threadId, located.value.threadId))
		if (!existing) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'thread' }))
		}
		if (existing.endedAt !== null) {
			return Result.ok({
				threadId: located.value.threadId,
				status: 'ended',
				recapPostId: existing.recapPostId,
			})
		}

		const sinceRes = await this.forum.listPostsSince(principal, located.value.threadId, 1, 100)
		const replies = sinceRes.isOk() ? sinceRes.value : []
		const participants = new Set(replies.map((p) => p.author.displayName))
		const highlights = replies
			.slice(-5)
			.map((p) => `- **${p.author.displayName}** (#${p.number}): ${excerptOf(p.body, 80)}`)

		const summaryLines = [
			'### 现场回顾纪要',
			'',
			`- 现场共产生 **${replies.length}** 条发言，**${participants.size}** 位成员参与。`,
			...(highlights.length > 0 ? ['', '**近期发言摘录：**', ...highlights] : []),
		]

		const recapCreated = await this.forum.createPost(principal, {
			threadId: located.value.threadId,
			body: summaryLines.join('\n'),
		})
		const recapPostId = recapCreated.isOk() ? recapCreated.value.id : null

		await this.db
			.update(liveThreads)
			.set({ endedAt: new Date(), recapPostId })
			.where(eq(liveThreads.threadId, located.value.threadId))
		this.forum.publishBus([`live:${located.value.threadId}`])
		return Result.ok({ threadId: located.value.threadId, status: 'ended', recapPostId })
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
					bodyExcerpt: excerptOf(p.body, 90),
					createdAt: p.createdAt,
				})),
			}
		}

		const first = await readState()
		if (options.wait === '1' && first.status === 'live' && first.posts.length === 0) {
			await this.forum.waitBus(
				[`live:${located.value.threadId}`],
				ACTIVITY_WAIT_MAX_MS,
				options.signal,
			)
			return Result.ok(await readState())
		}
		return Result.ok(first)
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

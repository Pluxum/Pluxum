import { Feature } from './feature.ts'
import { failure } from '@pluxum/domain'
import type { Principal } from '@pluxum/domain'
import { type ForumResult } from '@pluxum/core'
import { Result } from 'better-result'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { readerBaselines, threadReads } from '../database.ts'

/** The extension's ID: the key of its data in a thread's `ext` and its segment of the ext ingress. */
export const READS_EXT_ID = 'forum-reads'

/**
 * What a thread's `ext['forum-reads']` holds: the moment the viewer has read up to. The thread is
 * unread for them when its `lastPostAt` is later. Guests get nothing.
 */
export const ReadState = z.object({
	readThrough: z.iso.datetime(),
})
export type ReadState = z.infer<typeof ReadState>

const MarkInput = z.object({ threadId: z.string().max(64) })

/**
 * Unread markers on threads, as an extension of the forum: it keeps its own tables, attaches the
 * viewer's read position to every thread DTO, fills the `thread.view` slot of the frontend (which
 * reports a thread read once its last page is on screen) and serves one action behind the ext
 * ingress. Stopping it removes all three; the positions stay stored and return with it.
 */
export class ReadsFeature extends Feature {
	start(): void {
		this.onDispose(
			this.forum.registerUserRemoval({
				id: `${READS_EXT_ID}.removal`,
				remove: ({ userId }) =>
					this.db.transaction(async (tx) => {
						await tx.delete(threadReads).where(eq(threadReads.userId, userId))
						await tx.delete(readerBaselines).where(eq(readerBaselines.userId, userId))
					}),
			}),
		)
		this.onDispose(
			this.forum.registerEntityExtension({
				id: READS_EXT_ID,
				entity: 'thread',
				load: (threadIds, viewer) => this.states(threadIds, viewer),
			}),
		)
		this.onDispose(this.forum.registerUiSlots({ id: READS_EXT_ID, slots: ['thread.view'] }))
		this.onDispose(
			this.api.registerExtAction({
				extId: READS_EXT_ID,
				action: 'mark',
				method: 'POST',
				login: true,
				input: MarkInput,
				output: ReadState,
				handle: ({ principal, input }) => this.mark(principal, input.threadId),
			}),
		)
	}

	/**
	 * The viewer's read position on every given thread, in two queries. A thread they never read
	 * is read up to the moment they first looked at a list, so a new member does not meet a
	 * forum of bold titles. Guests have no position.
	 */
	async states(threadIds: readonly string[], viewer: Principal): Promise<Map<string, ReadState>> {
		const states = new Map<string, ReadState>()
		const userId = viewer.userId
		if (userId === null || threadIds.length === 0) return states
		const baseline = await this.baselineOf(userId)
		const rows = await this.db
			.select({ threadId: threadReads.threadId, readAt: threadReads.readAt })
			.from(threadReads)
			.where(and(eq(threadReads.userId, userId), inArray(threadReads.threadId, [...threadIds])))
		const readAt = new Map(rows.map((row) => [row.threadId, row.readAt]))
		for (const threadId of threadIds) {
			const at = readAt.get(threadId)
			const through = at !== undefined && at > baseline ? at : baseline
			states.set(threadId, { readThrough: through.toISOString() })
		}
		return states
	}

	/** The member's baseline, created on their first look. */
	private async baselineOf(userId: string): Promise<Date> {
		return this.db.transaction(async (tx) => {
			await tx.insert(readerBaselines).values({ userId }).onConflictDoNothing()
			const [row] = await tx
				.select({ since: readerBaselines.since })
				.from(readerBaselines)
				.where(eq(readerBaselines.userId, userId))
			return row?.since ?? new Date()
		})
	}

	/**
	 * Records that the principal has read a thread up to now and returns the new position. The
	 * core decides whether the thread can be seen; the write only ever moves the position forward,
	 * so a retry or an out-of-order call is safe.
	 */
	async mark(principal: Principal, threadId: string): Promise<ForumResult<ReadState>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locateThread(principal, threadId)
		if (located.isErr()) return Result.err(located.error)
		const [row] = await this.db
			.insert(threadReads)
			.values({ userId, threadId: located.value.threadId })
			.onConflictDoUpdate({
				target: [threadReads.userId, threadReads.threadId],
				set: { readAt: sql`greatest(${threadReads.readAt}, now())` },
			})
			.returning({ readAt: threadReads.readAt })
		return Result.ok({ readThrough: (row?.readAt ?? new Date()).toISOString() })
	}
}

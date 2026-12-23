import { Feature } from './feature.ts'
import { failure, isEntityId, type Principal } from '@pluxum/domain'
import { type ForumResult, type PostAfterWriteEvent } from '@pluxum/core'
import { Result } from 'better-result'
import { and, desc, eq, inArray, notInArray } from 'drizzle-orm'
import { z } from 'zod'
import { drafts } from '../database.ts'

/** The extension's ID: its segment of the ext ingress. */
export const DRAFTS_EXT_ID = 'forum-drafts'

/** A member keeps at most this many drafts; saving one more drops the longest untouched. */
export const DRAFTS_PER_USER = 50

/** Room for a post at the core's limit and some more, so a long draft can still be trimmed later. */
export const DRAFT_BODY_MAX = 40_000

/**
 * Where a draft is written: `topic` and `topic:title` (a new topic), `note` (a new note),
 * `reply:<threadId>` (the thread's reply box) and `reply:<threadId>:<postId>` (answering inside
 * a floor). Clients may use other keys of the same shape; only these are cleared when the post
 * goes out.
 */
const DraftKey = z
	.string()
	.max(120)
	.regex(/^[a-z]+(:[A-Za-z0-9_-]{1,64}){0,3}$/)

export const DraftState = z.object({
	key: z.string(),
	body: z.string(),
	/** What the client gave as the version it was written over; null when it gave none. */
	base: z.string().nullable(),
	/** When it was last saved; null when there is none. */
	updatedAt: z.string().nullable(),
})
export type DraftState = z.infer<typeof DraftState>

const SaveInput = z.object({
	key: DraftKey,
	/** Blank text removes the draft. */
	body: z.string().max(DRAFT_BODY_MAX),
	/** The version of a post being edited, so a draft of an older one can be told apart. */
	base: z.string().max(64).optional(),
})

/**
 * The draft keys a committed write uses up for its author. A scheduled publication uses up none:
 * its draft was cleared when it was queued, and what is there now is newer writing.
 */
export function spentKeys(event: PostAfterWriteEvent): string[] {
	if (event.kind !== 'thread.created' && event.kind !== 'post.created') return []
	if (event.scheduled) return []
	if (event.kind === 'thread.created') {
		return event.threadKind === 'note' ? ['note'] : ['topic', 'topic:title']
	}
	return [
		event.parentId === null
			? `reply:${event.threadId}`
			: `reply:${event.threadId}:${event.parentId}`,
	]
}

/**
 * Drafts kept on the server, so writing started on one device continues on another. Clients save
 * the text of a box as it is typed (`save`) and read it back when the box opens (`get`); a thread
 * or reply going out clears its draft. Contributes:
 * - `extActions` `get` and `save` under `/api/forum/ext/forum-drafts`;
 * - a post hook that clears the drafts a committed thread or reply used up.
 *
 * Stopping it leaves writing as it was before: nothing is saved, and boxes open empty.
 */
export class DraftsFeature extends Feature {
	start(): void {
		this.onDispose(
			this.forum.registerUserRemoval({
				id: `${DRAFTS_EXT_ID}.removal`,
				remove: ({ userId }) =>
					this.db.transaction(async (tx) => {
						await tx.delete(drafts).where(eq(drafts.userId, userId))
					}),
			}),
		)
		this.onDispose(
			this.forum.registerPostHook({
				id: `${DRAFTS_EXT_ID}.spent`,
				afterWrite: (event) => this.clearSpent(event),
			}),
		)
		this.onDispose(
			this.api.registerExtAction({
				extId: DRAFTS_EXT_ID,
				action: 'get',
				method: 'GET',
				login: true,
				input: z.object({ key: DraftKey }),
				output: DraftState,
				handle: ({ principal, input }) => this.get(principal, input.key),
			}),
		)
		this.onDispose(
			this.api.registerExtAction({
				extId: DRAFTS_EXT_ID,
				action: 'save',
				method: 'POST',
				login: true,
				input: SaveInput,
				output: DraftState,
				handle: ({ principal, input }) =>
					this.save(principal, input.key, input.body, input.base ?? null),
			}),
		)
	}

	async get(principal: Principal, key: string): Promise<ForumResult<DraftState>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const [row] = await this.db
			.select({ body: drafts.body, base: drafts.base, updatedAt: drafts.updatedAt })
			.from(drafts)
			.where(and(eq(drafts.userId, userId), eq(drafts.key, key)))
		return Result.ok({
			key,
			body: row?.body ?? '',
			base: row?.base ?? null,
			updatedAt: row?.updatedAt.toISOString() ?? null,
		})
	}

	/** Saves the text of a box, or removes the draft when the text is blank. */
	async save(
		principal: Principal,
		key: string,
		body: string,
		base: string | null,
	): Promise<ForumResult<DraftState>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (body.trim() === '') {
			await this.db.delete(drafts).where(and(eq(drafts.userId, userId), eq(drafts.key, key)))
			return Result.ok({ key, body: '', base: null, updatedAt: null })
		}
		const updatedAt = await this.db.transaction(async (tx) => {
			const now = new Date()
			await tx
				.insert(drafts)
				.values({ userId, key, body, base, updatedAt: now })
				.onConflictDoUpdate({
					target: [drafts.userId, drafts.key],
					set: { body, base, updatedAt: now },
				})
			// Over the limit: keep the newest ones.
			const kept = tx
				.select({ key: drafts.key })
				.from(drafts)
				.where(eq(drafts.userId, userId))
				.orderBy(desc(drafts.updatedAt))
				.limit(DRAFTS_PER_USER)
			await tx.delete(drafts).where(and(eq(drafts.userId, userId), notInArray(drafts.key, kept)))
			return now
		})
		return Result.ok({ key, body, base, updatedAt: updatedAt.toISOString() })
	}

	private async clearSpent(event: PostAfterWriteEvent): Promise<void> {
		const keys = spentKeys(event)
		const userId = event.principal.userId
		if (keys.length === 0 || userId === null || !isEntityId(userId)) return
		await this.db.delete(drafts).where(and(eq(drafts.userId, userId), inArray(drafts.key, keys)))
	}
}

import type { ForumApiService, ForumAuth, ForumResult, PostAfterWriteEvent } from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import {
	isEntityId,
	markdownExcerpt,
	noticeDetail,
	noticeFields,
	type Principal,
	type ThreadKind,
} from '@pluxum/domain'
import { definePlugin, deterministicUuid } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, desc, eq, inArray, notInArray, or } from 'drizzle-orm'
import { z } from 'zod'
import { migrationsDirOf } from '../migrations-dir.ts'
import { quotes, quotesTables } from './database.ts'
import { quotedTargets } from './parse.ts'

export { quotesSchema, quotesTables, type QuotesTables } from './database.ts'
export { quotedTargets, QUOTE_LIMIT, type QuoteTarget } from './parse.ts'

export const QUOTES_MIGRATIONS_DIR = migrationsDirOf('quotes')

/** The extension's ID: the key of its data in `ext` and its segment of the ext ingress. */
export const QUOTES_EXT_ID = 'forum-quotes'
export const QUOTES_POST_HOOK_ID = 'forum-quotes.sync'

/** How many quoting posts one page of `quoted-by` lists. */
export const QUOTED_BY_PAGE = 20
const EXCERPT_CHARS = 80

/** What a quoted thread's `ext['forum-quotes']` holds; threads nobody quotes have none. */
export type ThreadQuotes = Readonly<{ quotedBy: number }>

const Author = z.object({ id: z.string(), handle: z.string(), displayName: z.string() })

/** One post that quotes a thread, as the sidebar lists it. */
export const QuotingPost = z.object({
	postId: z.string(),
	threadRef: z.string(),
	threadKind: z.enum(['topic', 'note']),
	/** Empty for a note. */
	threadTitle: z.string(),
	floor: z.number().int().min(1),
	author: Author.nullable(),
	/** Its opening words, as plain text. */
	excerpt: z.string(),
	/** The floor of the quoted thread it links to; 1 for the thread itself. */
	targetFloor: z.number().int().min(1),
	quotedAt: z.string(),
})
export type QuotingPost = z.infer<typeof QuotingPost>

export const QuotedBy = z.object({ items: z.array(QuotingPost) })
export type QuotedBy = z.infer<typeof QuotedBy>

// GET inputs arrive as query strings.
const QuotedByInput = z.object({ threadId: z.string().max(64) })

/** A UUID (version 8, name-based) for the notice that one post quoted another. */
export function quoteNoticeId(sourcePostId: string, targetPostId: string): string {
	return deterministicUuid(`quoted:${sourcePostId}:${targetPostId}`)
}

/** Plain text of a Markdown body, cut at `max` characters. */
export function excerptOf(body: string, max = EXCERPT_CHARS): string {
	return markdownExcerpt(body, max)
}

type SourcePost = Readonly<{
	postId: string
	threadId: string
	threadRef: string
	threadKind: ThreadKind
	floor: number
	authorId: string
	principal: Principal
	body: string
}>

/**
 * Quote-reposts (「转发」). A post that links to a thread or floor of this forum quotes it: the
 * plugin reads the links out of every post after it is written and keeps one row per quoting post
 * and quoted floor, so edits and deletions stay in step. Links within one thread are not quotes.
 *
 * Contributes:
 * - `entityExtensions`: `quotedBy`, the number of posts quoting a thread;
 * - `uiSlots`: 「转发」 in a post's menu (`post.actions`), which opens the note box with the
 *   floor's link, and 「被这些帖子引用」 in the thread sidebar (`thread.sidebar`); a link standing
 *   alone in its paragraph shows as a card (`post.embeds`, drawn by the frontend);
 * - `extActions` `GET /api/forum/ext/forum-quotes/quoted-by?threadId=`;
 * - a `post.quoted` notice to the quoted post's author;
 * - `postHooks` (`forum-quotes.sync`).
 *
 * Stopping it removes all of that; the rows stay stored, and posts written meanwhile are not read.
 */
export class ForumQuotesPlugin extends definePlugin({
	id: 'quotes',
	inject: ['forum', 'api', 'auth'],
	database: quotesTables,
}) {
	override setup(): void {
		const forum: ForumApi = this.forum
		const api: ForumApiService = this.api

		forum.registerEntityExtension({
			id: QUOTES_EXT_ID,
			entity: 'thread',
			load: (threadIds, viewer) => this.threadQuotes(threadIds, viewer),
		})
		forum.registerUiSlots({
			id: QUOTES_EXT_ID,
			slots: ['post.actions', 'thread.sidebar', 'post.embeds'],
		})
		forum.registerPostHook({
			id: QUOTES_POST_HOOK_ID,
			afterWrite: (event) => this.sync(event),
		})
		api.registerExtAction({
			extId: QUOTES_EXT_ID,
			action: 'quoted-by',
			method: 'GET',
			login: false,
			input: QuotedByInput,
			output: QuotedBy,
			handle: ({ principal, input }) => this.quotedBy(principal, input.threadId),
		})
	}

	/** How many posts the viewer can see quote each of the given threads, for those quoted at all. */
	async threadQuotes(
		threadIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, ThreadQuotes>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.ctx.db
			.selectDistinct({
				threadId: quotes.targetThreadId,
				sourceThreadId: quotes.sourceThreadId,
				sourcePostId: quotes.sourcePostId,
			})
			.from(quotes)
			.where(inArray(quotes.targetThreadId, ids))
		if (rows.length === 0) return new Map()
		// A count that included hidden categories would tell that someone there quoted the thread.
		const [slugs, categories] = await Promise.all([
			this.forum.threadCategorySlugs([...new Set(rows.map((row) => row.sourceThreadId))]),
			this.forum.listCategories(viewer),
		])
		const visible = new Set(categories.map((category) => category.slug))
		const counts = new Map<string, number>()
		for (const row of rows) {
			const slug = slugs.get(row.sourceThreadId)
			if (slug === undefined || !visible.has(slug)) continue
			counts.set(row.threadId, (counts.get(row.threadId) ?? 0) + 1)
		}
		return new Map([...counts].map(([threadId, quotedBy]) => [threadId, { quotedBy }]))
	}

	/** The newest posts quoting a thread that the principal may see. */
	async quotedBy(principal: Principal, threadId: string): Promise<ForumResult<QuotedBy>> {
		const thread = await this.forum.locateThread(principal, threadId)
		if (thread.isErr()) return Result.err(thread.error)
		const rows = await this.ctx.db
			.select()
			.from(quotes)
			.where(eq(quotes.targetThreadId, thread.value.threadId))
			.orderBy(desc(quotes.createdAt))
			// Some may be hidden from this reader, and one post can quote several floors.
			.limit(QUOTED_BY_PAGE * 3)
		// One post can quote several floors of the thread; it is listed once, at its newest row.
		const firsts = [
			...new Map(rows.toReversed().map((row) => [row.sourcePostId, row])).values(),
		].toReversed()
		// An anonymous thread's posts must not name who wrote them.
		const anonymous = await this.forum.anonymousThreadIds(firsts.map((row) => row.sourceThreadId))
		const located = await Promise.all(
			firsts.map(async (row) => {
				const [source, target] = await Promise.all([
					this.forum.locatePost(principal, row.sourcePostId),
					this.forum.locatePost(principal, row.targetPostId),
				])
				if (source.isErr()) return null
				const author = anonymous.has(row.sourceThreadId)
					? null
					: await this.forum.getUser(source.value.authorId)
				const item: QuotingPost = {
					postId: source.value.postId,
					threadRef: source.value.threadRef,
					threadKind: source.value.threadKind,
					threadTitle: source.value.threadTitle,
					floor: source.value.postNumber,
					author: author?.isOk()
						? {
								id: author.value.id,
								handle: author.value.handle,
								displayName: author.value.displayName,
							}
						: null,
					excerpt: excerptOf(source.value.body),
					targetFloor: target.isOk() ? target.value.postNumber : 1,
					quotedAt: row.createdAt.toISOString(),
				}
				return item
			}),
		)
		const items = located.filter((item) => item !== null).slice(0, QUOTED_BY_PAGE)
		return Result.ok({ items })
	}

	/** Keeps the rows in step with what each post links to now. */
	private async sync(event: PostAfterWriteEvent): Promise<void> {
		switch (event.kind) {
			case 'thread.created':
				await this.record({
					postId: event.postId,
					threadId: event.threadId,
					threadRef: event.threadRef,
					threadKind: event.threadKind,
					floor: 1,
					authorId: event.authorId,
					principal: event.principal,
					body: event.body,
				})
				return
			case 'post.created':
				await this.record({
					postId: event.postId,
					threadId: event.threadId,
					threadRef: event.threadRef,
					threadKind: event.threadKind,
					floor: event.postNumber,
					authorId: event.authorId,
					principal: event.principal,
					body: event.body,
				})
				return
			case 'post.updated': {
				// The edit event has no kind; the post's own location does.
				const located = await this.forum.locatePost(event.principal, event.postId)
				if (located.isErr()) return
				await this.record({
					postId: event.postId,
					threadId: event.threadId,
					threadRef: event.threadRef,
					threadKind: located.value.threadKind,
					floor: event.postNumber,
					authorId: event.authorId,
					principal: event.principal,
					body: event.body,
				})
				return
			}
			case 'post.deleted':
				await this.ctx.db
					.delete(quotes)
					.where(or(eq(quotes.sourcePostId, event.postId), eq(quotes.targetPostId, event.postId)))
				return
			case 'thread.deleted':
				await this.ctx.db
					.delete(quotes)
					.where(
						or(
							eq(quotes.sourceThreadId, event.threadId),
							eq(quotes.targetThreadId, event.threadId),
						),
					)
				return
			default:
		}
	}

	/** Replaces a post's rows with the floors its text links to, and tells the newly quoted. */
	private async record(source: SourcePost): Promise<void> {
		// Only what the writer could see counts, so a link cannot reveal a hidden thread.
		const located = await Promise.all(
			quotedTargets(source.body, this.ownHost()).map((target) =>
				this.forum.locateFloorPost(source.principal, target.ref, target.floor),
			),
		)
		const targets = located
			.filter((result) => result.isOk())
			.map((result) => result.value)
			.filter((target) => target.threadId !== source.threadId)
		const ids = targets.map((target) => target.postId)
		const added = await this.ctx.db.transaction(async (tx) => {
			await tx
				.delete(quotes)
				.where(
					ids.length === 0
						? eq(quotes.sourcePostId, source.postId)
						: and(eq(quotes.sourcePostId, source.postId), notInArray(quotes.targetPostId, ids)),
				)
			if (targets.length === 0) return []
			return tx
				.insert(quotes)
				.values(
					targets.map((target) => ({
						sourcePostId: source.postId,
						sourceThreadId: source.threadId,
						targetThreadId: target.threadId,
						targetPostId: target.postId,
					})),
				)
				.onConflictDoNothing()
				.returning({ targetPostId: quotes.targetPostId })
		})
		const fresh = new Set(added.map((row) => row.targetPostId))
		await Promise.all(
			targets
				.filter((target) => fresh.has(target.postId) && target.authorId !== source.authorId)
				.map((target) => this.notifyQuoted(source, target.postId, target.authorId)),
		)
	}

	private ownHost(): string | null {
		const auth: ForumAuth = this.auth
		const origin = auth.publicOrigin()
		if (origin === null) return null
		try {
			return new URL(origin).host
		} catch {
			return null
		}
	}

	private async notifyQuoted(
		source: SourcePost,
		targetPostId: string,
		recipientId: string,
	): Promise<void> {
		try {
			// Someone who cannot see the quoting post is not told about it.
			const viewer = await this.forum.principalOf(recipientId)
			if ((await this.forum.locatePost(viewer, source.postId)).isErr()) return
			const actor = await this.forum.getUser(source.authorId)
			if (actor.isErr()) return
			const detail = noticeDetail('notice.quoted', { actor: actor.value.displayName })
			const excerpt = excerptOf(source.body, 120)
			await this.forum.deliverNotification({
				// One notice per quoting post and quoted floor, however often the post is edited.
				id: quoteNoticeId(source.postId, targetPostId),
				recipientId,
				kind: 'post.quoted',
				...noticeFields(detail),
				...(excerpt === '' ? {} : { body: excerpt }),
				path: `/t/${source.threadRef}/${source.floor}`,
				threadId: source.threadId,
				postId: source.postId,
				actor: actor.value,
				createdAt: new Date().toISOString(),
			})
		} catch (error) {
			// The quote is saved; a notice that cannot go out is not worth failing it for.
			this.ctx.log.error('could not send the quoted notice', { error, postId: source.postId })
		}
	}
}

export default ForumQuotesPlugin

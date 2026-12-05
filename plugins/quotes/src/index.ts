import { createHash } from 'node:crypto'
import {
	isEntityId,
	noticeDetail,
	type Principal,
	type ThreadKind,
	hideSpoilersInSource,
} from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth } from '@pluxum/auth'
import { ForumCorePlugin, type ForumResult, type PostAfterWriteEvent } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import { and, count, countDistinct, desc, eq, inArray, notInArray, or, sql } from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import { quotes, QuotesDatabase } from './database'
import { quotedTargets } from './parse'
import { QuotesWorkbench, type QuotesStatus } from './workbench'

export { quotedTargets, QUOTE_LIMIT, type QuoteTarget } from './parse'

const WorkbenchRef = defineServiceRef<Workbench>()

/** The extension's ID: the key of its data in `ext` and its segment of the ext ingress. */
export const QUOTES_EXT_ID = 'forum-quotes'
export const QUOTES_POST_HOOK_ID = 'forum-quotes.sync'

/** How many quoting posts one page of `quoted-by` lists. */
export const QUOTED_BY_PAGE = 20
const EXCERPT_CHARS = 80

/** What a quoted thread's `ext['forum-quotes']` holds; threads nobody quotes have none. */
export type ThreadQuotes = Readonly<{ quotedBy: number }>

const Author = Type.Object({ id: Type.String(), handle: Type.String(), displayName: Type.String() })

/** One post that quotes a thread, as the sidebar lists it. */
export const QuotingPost = Type.Object({
	postId: Type.String(),
	threadRef: Type.String(),
	threadKind: Type.Union([Type.Literal('topic'), Type.Literal('note')]),
	/** Empty for a note. */
	threadTitle: Type.String(),
	floor: Type.Integer({ minimum: 1 }),
	author: Type.Union([Author, Type.Null()]),
	/** Its opening words, as plain text. */
	excerpt: Type.String(),
	/** The floor of the quoted thread it links to; 1 for the thread itself. */
	targetFloor: Type.Integer({ minimum: 1 }),
	quotedAt: Type.String(),
})
export type QuotingPost = Static<typeof QuotingPost>

export const QuotedBy = Type.Object({ items: Type.Array(QuotingPost) })
export type QuotedBy = Static<typeof QuotedBy>

// GET inputs arrive as query strings.
const QuotedByInput = Type.Object({ threadId: Type.String({ maxLength: 64 }) })

/** A UUID (version 8, name-based) for the notice that one post quoted another. */
export function quoteNoticeId(sourcePostId: string, targetPostId: string): string {
	const hex = createHash('sha256').update(`quoted:${sourcePostId}:${targetPostId}`).digest('hex')
	const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** Plain text of a Markdown body, cut at `max` characters. */
export function excerptOf(body: string, max = EXCERPT_CHARS): string {
	const text = hideSpoilersInSource(body)
		.replaceAll(/```[\s\S]*?```|~~~[\s\S]*?~~~/gu, ' ')
		.replaceAll(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
		.replaceAll(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
		.replaceAll(/[`*_~>#|]/gu, '')
		.replaceAll(/\s+/gu, ' ')
		.trim()
	const chars = Array.from(text)
	return chars.length <= max ? text : `${chars.slice(0, max).join('')}…`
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
// PGlite compiles its WASM module on first use, which can exceed the default start timeout.
@Plugin({ displayName: 'Pluxum Quotes', startTimeoutMs: 30_000 })
export class ForumQuotesPlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof QuotesDatabase>

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
		private readonly auth: ForumAuth,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(QuotesDatabase)
		this.ctx.effects.defer(
			this.core.registerUserRemoval({
				id: `${QUOTES_EXT_ID}.removal`,
				remove: async ({ userId, ghostId }) => {
					await this.database.transaction((tx) =>
						tx
							.update(quotes)
							.set({ sourceAuthorId: ghostId })
							.where(eq(quotes.sourceAuthorId, userId)),
					)
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: QUOTES_EXT_ID,
				entity: 'thread',
				load: (threadIds) => this.threadQuotes(threadIds),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: QUOTES_EXT_ID,
				slots: ['post.actions', 'thread.sidebar', 'post.embeds'],
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPostHook({
				id: QUOTES_POST_HOOK_ID,
				afterWrite: (event) => this.sync(event),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: QUOTES_EXT_ID,
				action: 'quoted-by',
				method: 'GET',
				login: false,
				input: QuotedByInput,
				output: QuotedBy,
				handle: ({ principal, input }) => this.quotedBy(principal, input.threadId),
			}),
		)
		this.ctx.service(WorkbenchRef)?.publish(QuotesWorkbench, {
			quotes: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<QuotesStatus> {
		const [[all], [threads]] = await this.database.read((db) =>
			Promise.all([
				db.select({ value: count() }).from(quotes),
				db.select({ value: countDistinct(quotes.targetThreadId) }).from(quotes),
			]),
		)
		return { quotes: all?.value ?? 0, quotedThreads: threads?.value ?? 0 }
	}

	/** Aggregated thread-to-thread quote edges (used by the thread relation graph plugin). */
	async listEdges(
		options: Readonly<{ threadIds?: readonly string[]; limit?: number }> = {},
	): Promise<Array<Readonly<{ sourceThreadId: string; targetThreadId: string; count: number }>>> {
		const ids = options.threadIds?.filter(isEntityId)
		if (ids !== undefined && ids.length === 0) return []
		const limit = Math.min(Math.max(1, options.limit ?? 200), 500)
		const rows = await this.database.read((db) =>
			db
				.select({
					sourceThreadId: quotes.sourceThreadId,
					targetThreadId: quotes.targetThreadId,
					count: sql<number>`count(*)::int`,
				})
				.from(quotes)
				.where(
					ids === undefined
						? undefined
						: or(inArray(quotes.sourceThreadId, ids), inArray(quotes.targetThreadId, ids)),
				)
				.groupBy(quotes.sourceThreadId, quotes.targetThreadId)
				.orderBy(desc(sql`count(*)`))
				.limit(limit),
		)
		return rows
	}

	/** How many posts quote each of the given threads, for those quoted at all. */
	async threadQuotes(threadIds: readonly string[]): Promise<Map<string, ThreadQuotes>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.database.read((db) =>
			db
				.select({ threadId: quotes.targetThreadId, value: countDistinct(quotes.sourcePostId) })
				.from(quotes)
				.where(inArray(quotes.targetThreadId, ids))
				.groupBy(quotes.targetThreadId),
		)
		return new Map(rows.map((row) => [row.threadId, { quotedBy: row.value }]))
	}

	/** The newest posts quoting a thread that the principal may see. */
	async quotedBy(principal: Principal, threadId: string): Promise<ForumResult<QuotedBy>> {
		const thread = await this.core.locateThread(principal, threadId)
		if (thread.isErr()) return Result.err(thread.error)
		const rows = await this.database.read((db) =>
			db
				.select()
				.from(quotes)
				.where(eq(quotes.targetThreadId, thread.value.threadId))
				.orderBy(desc(quotes.createdAt))
				// Some may be hidden from this reader, and one post can quote several floors.
				.limit(QUOTED_BY_PAGE * 3),
		)
		// One post can quote several floors of the thread; it is listed once, at its newest row.
		const firsts = [
			...new Map(rows.toReversed().map((row) => [row.sourcePostId, row])).values(),
		].toReversed()
		// An anonymous thread's posts must not name who wrote them.
		const anonymous = await this.core.anonymousThreadIds(firsts.map((row) => row.sourceThreadId))
		const located = await Promise.all(
			firsts.map(async (row) => {
				const [source, target] = await Promise.all([
					this.core.locatePost(principal, row.sourcePostId),
					this.core.locatePost(principal, row.targetPostId),
				])
				if (source.isErr()) return null
				const author = anonymous.has(row.sourceThreadId)
					? null
					: await this.core.getUser(source.value.authorId)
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
				const located = await this.core.locatePost(event.principal, event.postId)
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
				await this.database.transaction((tx) =>
					tx
						.delete(quotes)
						.where(
							or(eq(quotes.sourcePostId, event.postId), eq(quotes.targetPostId, event.postId)),
						),
				)
				return
			case 'thread.deleted':
				await this.database.transaction((tx) =>
					tx
						.delete(quotes)
						.where(
							or(
								eq(quotes.sourceThreadId, event.threadId),
								eq(quotes.targetThreadId, event.threadId),
							),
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
				this.core.locateFloorPost(source.principal, target.ref, target.floor),
			),
		)
		const targets = located
			.filter((result) => result.isOk())
			.map((result) => result.value)
			.filter((target) => target.threadId !== source.threadId)
		const ids = targets.map((target) => target.postId)
		const added = await this.database.transaction(async (tx) => {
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
						sourceAuthorId: source.authorId,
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
		const origin = this.auth.publicOrigin()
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
			const viewer = await this.core.principalOf(recipientId)
			if ((await this.core.locatePost(viewer, source.postId)).isErr()) return
			const actor = await this.core.getUser(source.authorId)
			if (actor.isErr()) return
			const detail = noticeDetail('notice.quoted', { actor: actor.value.displayName })
			const excerpt = excerptOf(source.body, 120)
			await this.core.deliverNotification({
				// One notice per quoting post and quoted floor, however often the post is edited.
				id: quoteNoticeId(source.postId, targetPostId),
				recipientId,
				kind: 'post.quoted',
				title: detail.title,
				titleKey: detail.key,
				titleParams: detail.params,
				...(excerpt === '' ? {} : { body: excerpt }),
				path: `/t/${source.threadRef}/${source.floor}`,
				threadId: source.threadId,
				postId: source.postId,
				actor: actor.value,
				createdAt: new Date().toISOString(),
			})
		} catch (error) {
			// The quote is saved; a notice that cannot go out is not worth failing it for.
			this.ctx.logger.error('could not send the quoted notice', { error, postId: source.postId })
		}
	}
}

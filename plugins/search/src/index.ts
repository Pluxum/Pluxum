import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type {
	IndexablePost,
	PostAfterWriteEvent,
	SearchProviderHit,
	SearchProviderQuery,
	SearchProviderResult,
} from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import { hideSpoilersInSource } from '@pluxum/domain'
import { definePlugin, type PluginDatabase } from '@pluxum/sdk'
import { and, count, desc, eq, gt, inArray, lte, notInArray, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { searchDocuments, searchTables, type SearchTables } from './database.ts'
import {
	buildSnippetHtml,
	createSearchTokenizer,
	stripMarkup,
	type SearchTokenizer,
} from './tokenize.ts'

export { searchSchema, searchTables, type SearchTables } from './database.ts'
export {
	buildSnippetHtml,
	createSearchTokenizer,
	escapeHtml,
	normalizeForSearch,
	stripMarkup,
	type SearchTokenizer,
} from './tokenize.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const SEARCH_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')

export const SEARCH_PROVIDER_ID = 'forum-search.pg'
export const SEARCH_POST_HOOK_ID = 'forum-search.indexer'

const BACKFILL_BATCH_SIZE = 200

export const ForumSearchConfig = z.object({
	/** Domain or community words added to Jieba's dictionary; changing them re-indexes every post. */
	customWords: z
		.array(z.string().trim().min(1).max(64))
		.default([])
		.meta({
			title: '自定义词',
			description: '保存后重建索引',
			'x-ui': { itemLabel: '词', addLabel: '添加词' },
		}),
	/** Length of the excerpt shown under each search hit, in characters. */
	snippetChars: z
		.number()
		.int()
		.min(40)
		.max(600)
		.default(160)
		.meta({
			title: '摘要长度',
			'x-ui': { step: 20 },
		}),
})
export type ForumSearchConfig = z.infer<typeof ForumSearchConfig>

type PreparedDocument = Readonly<{
	postId: string
	threadId: string
	categoryId: string
	authorId: string
	opening: boolean
	title: string
	plainBody: string
	titleTokens: string
	bodyTokens: string
	contentHash: string
	createdAt: Date
}>

type ActiveBackfillState = {
	readonly touchedPosts: Set<string>
	readonly deletedPosts: Set<string>
	readonly deletedThreads: Set<string>
}

function sameWords(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((word, index) => word === b[index])
}

function hashWords(customWords: readonly string[]): string {
	return createHash('sha256').update(JSON.stringify(customWords)).digest('hex')
}

function computeContentHash(
	wordsHash: string,
	input: {
		categoryId: string
		authorId: string
		opening: boolean
		title: string
		body: string
		createdAt: string
	},
): string {
	return createHash('sha256')
		.update(
			JSON.stringify([
				wordsHash,
				input.categoryId,
				input.authorId,
				input.opening,
				input.title,
				input.body,
				input.createdAt,
			]),
		)
		.digest('hex')
}

function vectorExpression(titleTokens: string, bodyTokens: string): SQL {
	return sql`setweight(to_tsvector('simple', ${titleTokens}), 'A') || setweight(to_tsvector('simple', ${bodyTokens}), 'B')`
}

// Keep `@pluxum/core/types` imported as a type so Services['forum'] augmentation stays visible.
type _RequiredServices = readonly [ForumApi]

/** What other parts of the host may ask of the running search plugin (`Services['search']`). */
export type SearchApi = Readonly<{
	/** Rebuilds the whole index, or joins the rebuild already running; answers with the posts indexed. */
	reindex(): Promise<number>
}>

declare module '@pluxum/sdk' {
	interface Services {
		search: SearchApi
	}
}

/**
 * Full-text search backed by `@node-rs/jieba` segmentation in Node and PostgreSQL's built-in
 * `'simple'` `tsvector` + GIN index (identical behaviour on PGlite and native PostgreSQL).
 *
 * Stopping this plugin withdraws both the `postHooks` listener and the `searchProviders` backend:
 * `/api/forum/meta` reports `search.available: false` and `/api/forum/search` answers 503.
 */
export class ForumSearchPlugin extends definePlugin({
	id: 'search',
	inject: ['forum'],
	provides: 'search',
	config: ForumSearchConfig,
	database: searchTables,
}) {
	private tokenizer!: SearchTokenizer
	private wordsHash = ''
	private activeBackfill: ActiveBackfillState | null = null
	private rebuildInFlight: Promise<number> | null = null

	override async setup(): Promise<SearchApi> {
		this.tokenizer = createSearchTokenizer(this.ctx.config.customWords)
		this.wordsHash = hashWords(this.ctx.config.customWords)

		this.forum.registerUserRemoval({
			id: 'forum-search.removal',
			remove: async ({ userId, ghostId }) => {
				await this.ctx.db
					.update(searchDocuments)
					.set({ authorId: ghostId })
					.where(eq(searchDocuments.authorId, userId))
			},
		})
		this.forum.registerPaletteCommands({
			id: 'forum-search',
			commands: [{ id: 'page', label: '搜索', keywords: ['查找', 'search'], href: '/search' }],
		})

		const stopController = new AbortController()
		this.ctx.onDispose(async () => {
			stopController.abort()
			if (this.rebuildInFlight !== null) {
				await this.rebuildInFlight.catch(() => {})
			}
		})

		// New custom words change how every post is segmented: swap the tokenizer at once, then
		// re-index in the background so searches keep answering while it runs.
		this.ctx.onConfigChange((next, prev) => {
			if (sameWords(prev.customWords, next.customWords)) return
			this.tokenizer = createSearchTokenizer(next.customWords)
			this.wordsHash = hashWords(next.customWords)
			// A rebuild already running may have used the old words for some posts: run another after it.
			const previous = this.rebuildInFlight ?? Promise.resolve(0)
			void previous
				.catch(() => 0)
				.then(() => this.rebuildIndex(stopController.signal))
				.then(
					(indexed) => this.ctx.log.info('search index rebuilt for new custom words', { indexed }),
					(error: unknown) => {
						if (!stopController.signal.aborted) {
							this.ctx.log.error('search re-index failed', { error })
						}
					},
				)
		})

		// Register hook and provider first so search is available immediately while backfilling.
		this.forum.registerPostHook({
			id: SEARCH_POST_HOOK_ID,
			afterWrite: (event) => this.onPostAfterWrite(event),
		})
		this.forum.registerSearchProvider({
			id: SEARCH_PROVIDER_ID,
			search: (query) => this.searchPosts(query),
		})

		// Run incremental backfill in the background; unchanged documents are skipped by content hash.
		void this.rebuildIndex(stopController.signal).then(
			(indexed) => this.ctx.log.info('search background backfill finished', { indexed }),
			(error: unknown) => {
				if (!stopController.signal.aborted) {
					this.ctx.log.error('search background backfill failed', { error })
				}
			},
		)

		return { reindex: () => this.rebuildIndex(stopController.signal) }
	}

	/**
	 * Scans visible posts from `forum` in batches, upserting current documents and pruning rows
	 * that were deleted while this plugin was stopped. Returns the number of indexed posts.
	 */
	async rebuildIndex(signal?: AbortSignal): Promise<number> {
		if (this.rebuildInFlight !== null) return this.rebuildInFlight
		const run = this.backfill(signal).finally(() => {
			if (this.rebuildInFlight === run) this.rebuildInFlight = null
		})
		this.rebuildInFlight = run
		return run
	}

	private async backfill(signal?: AbortSignal): Promise<number> {
		const state: ActiveBackfillState = {
			touchedPosts: new Set(),
			deletedPosts: new Set(),
			deletedThreads: new Set(),
		}
		this.activeBackfill = state
		try {
			return await this.backfillBatch(undefined, state, signal)
		} finally {
			if (this.activeBackfill === state) this.activeBackfill = null
		}
	}

	private async backfillBatch(
		cursor: string | undefined,
		state: ActiveBackfillState,
		signal?: AbortSignal,
	): Promise<number> {
		signal?.throwIfAborted()
		const batch = await this.forum.listIndexablePosts({
			afterPostId: cursor,
			limit: BACKFILL_BATCH_SIZE,
		})
		signal?.throwIfAborted()

		const isLastBatch = batch.length < BACKFILL_BATCH_SIZE
		const lastPostId = batch.at(-1)?.postId
		const rangeConditions: SQL[] = []
		if (cursor !== undefined) {
			rangeConditions.push(gt(searchDocuments.postId, cursor))
		}
		if (!isLastBatch && lastPostId !== undefined) {
			rangeConditions.push(lte(searchDocuments.postId, lastPostId))
		}

		const keepIds = new Set<string>(state.touchedPosts)
		const candidateItems: Array<{ item: IndexablePost; hash: string }> = []
		const wordsHash = this.wordsHash
		for (const item of batch) {
			if (state.deletedPosts.has(item.postId) || state.deletedThreads.has(item.threadId)) continue
			keepIds.add(item.postId)
			if (!state.touchedPosts.has(item.postId)) {
				candidateItems.push({
					item,
					hash: computeContentHash(wordsHash, {
						categoryId: item.categoryId,
						authorId: item.authorId,
						opening: item.opening,
						title: item.threadTitle,
						body: item.body,
						createdAt: item.createdAt,
					}),
				})
			}
		}

		const existingHashes = new Map<string, string>()
		if (candidateItems.length > 0) {
			const existingRows = await this.ctx.db
				.select({
					postId: searchDocuments.postId,
					contentHash: searchDocuments.contentHash,
				})
				.from(searchDocuments)
				.where(
					inArray(
						searchDocuments.postId,
						candidateItems.map(({ item }) => item.postId),
					),
				)
			for (const row of existingRows) {
				existingHashes.set(row.postId, row.contentHash)
			}
		}

		const toUpsert = candidateItems
			.filter(({ item, hash }) => existingHashes.get(item.postId) !== hash)
			.map(({ item, hash }) => this.prepareIndexable(item, hash))

		await this.ctx.db.transaction(async (tx) => {
			const staleWhere =
				keepIds.size > 0
					? and(...rangeConditions, notInArray(searchDocuments.postId, [...keepIds]))
					: rangeConditions.length > 0
						? and(...rangeConditions)
						: undefined
			if (staleWhere !== undefined) {
				await tx.delete(searchDocuments).where(staleWhere)
			} else if (keepIds.size === 0) {
				await tx.delete(searchDocuments)
			}

			if (toUpsert.length > 0) {
				await this.upsertDocuments(tx, toUpsert)
			}
		})

		const indexedInBatch = candidateItems.length
		if (isLastBatch || lastPostId === undefined) return indexedInBatch
		return indexedInBatch + (await this.backfillBatch(lastPostId, state, signal))
	}

	private prepareDocument(
		input: {
			postId: string
			threadId: string
			categoryId: string
			authorId: string
			opening: boolean
			title: string
			body: string
			createdAt: string
		},
		contentHash?: string,
	): PreparedDocument {
		const cleanTitle = stripMarkup(input.title) || input.title.trim()
		const plainBody = stripMarkup(hideSpoilersInSource(input.body))
		const titleTokens = input.opening ? this.tokenizer.tokenizeForIndex(cleanTitle) : ''
		const bodyTokens = this.tokenizer.tokenizeForIndex(plainBody)
		return {
			postId: input.postId,
			threadId: input.threadId,
			categoryId: input.categoryId,
			authorId: input.authorId,
			opening: input.opening,
			title: input.title,
			plainBody,
			titleTokens,
			bodyTokens,
			contentHash: contentHash ?? computeContentHash(this.wordsHash, input),
			createdAt: new Date(input.createdAt),
		}
	}

	private prepareIndexable(item: IndexablePost, contentHash: string): PreparedDocument {
		return this.prepareDocument(
			{
				postId: item.postId,
				threadId: item.threadId,
				categoryId: item.categoryId,
				authorId: item.authorId,
				opening: item.opening,
				title: item.threadTitle,
				body: item.body,
				createdAt: item.createdAt,
			},
			contentHash,
		)
	}

	private async upsertDocuments(
		db: PluginDatabase<SearchTables>,
		docs: readonly PreparedDocument[],
	): Promise<void> {
		if (docs.length === 0) return
		await db
			.insert(searchDocuments)
			.values(
				docs.map((doc) => ({
					postId: doc.postId,
					threadId: doc.threadId,
					categoryId: doc.categoryId,
					authorId: doc.authorId,
					opening: doc.opening,
					title: doc.title,
					plainBody: doc.plainBody,
					titleTokens: doc.titleTokens,
					bodyTokens: doc.bodyTokens,
					contentHash: doc.contentHash,
					searchVector: vectorExpression(doc.titleTokens, doc.bodyTokens),
					createdAt: doc.createdAt,
				})),
			)
			.onConflictDoUpdate({
				target: searchDocuments.postId,
				set: {
					threadId: sql`excluded.thread_id`,
					categoryId: sql`excluded.category_id`,
					authorId: sql`excluded.author_id`,
					opening: sql`excluded.opening`,
					title: sql`excluded.title`,
					plainBody: sql`excluded.plain_body`,
					titleTokens: sql`excluded.title_tokens`,
					bodyTokens: sql`excluded.body_tokens`,
					contentHash: sql`excluded.content_hash`,
					searchVector: sql`excluded.search_vector`,
					createdAt: sql`excluded.created_at`,
				},
			})
	}

	private async onPostAfterWrite(event: PostAfterWriteEvent): Promise<void> {
		const backfill = this.activeBackfill
		// Anonymous threads must never enter the index (and any prior rows are purged if toggled).
		if (event.anonymous) {
			backfill?.deletedThreads.add(event.threadId)
			await this.ctx.db.delete(searchDocuments).where(eq(searchDocuments.threadId, event.threadId))
			return
		}
		switch (event.kind) {
			case 'thread.created': {
				backfill?.deletedPosts.delete(event.postId)
				backfill?.deletedThreads.delete(event.threadId)
				backfill?.touchedPosts.add(event.postId)
				const doc = this.prepareDocument({
					postId: event.postId,
					threadId: event.threadId,
					categoryId: event.categoryId,
					authorId: event.authorId,
					opening: true,
					title: event.title,
					body: event.body,
					createdAt: event.createdAt,
				})
				await this.upsertDocuments(this.ctx.db, [doc])
				return
			}
			case 'thread.updated': {
				backfill?.touchedPosts.add(event.postId)
				const openingDoc = this.prepareDocument({
					postId: event.postId,
					threadId: event.threadId,
					categoryId: event.categoryId,
					authorId: event.authorId,
					opening: true,
					title: event.title,
					body: event.body,
					createdAt: event.createdAt,
				})
				await this.ctx.db.transaction(async (tx) => {
					await this.upsertDocuments(tx, [openingDoc])
					await tx
						.update(searchDocuments)
						.set({ title: event.title, categoryId: event.categoryId })
						.where(
							and(eq(searchDocuments.threadId, event.threadId), eq(searchDocuments.opening, false)),
						)
				})
				return
			}
			case 'thread.deleted': {
				backfill?.deletedThreads.add(event.threadId)
				await this.ctx.db
					.delete(searchDocuments)
					.where(eq(searchDocuments.threadId, event.threadId))
				return
			}
			case 'post.created': {
				backfill?.deletedPosts.delete(event.postId)
				backfill?.touchedPosts.add(event.postId)
				const doc = this.prepareDocument({
					postId: event.postId,
					threadId: event.threadId,
					categoryId: event.categoryId,
					authorId: event.authorId,
					opening: false,
					title: event.threadTitle,
					body: event.body,
					createdAt: event.createdAt,
				})
				await this.upsertDocuments(this.ctx.db, [doc])
				return
			}
			case 'post.updated': {
				backfill?.touchedPosts.add(event.postId)
				const doc = this.prepareDocument({
					postId: event.postId,
					threadId: event.threadId,
					categoryId: event.categoryId,
					authorId: event.authorId,
					opening: event.opening,
					title: event.threadTitle,
					body: event.body,
					createdAt: event.createdAt,
				})
				await this.upsertDocuments(this.ctx.db, [doc])
				return
			}
			case 'post.deleted': {
				backfill?.deletedPosts.add(event.postId)
				backfill?.touchedPosts.delete(event.postId)
				await this.ctx.db.delete(searchDocuments).where(eq(searchDocuments.postId, event.postId))
				return
			}
		}
	}

	private async searchPosts(query: SearchProviderQuery): Promise<SearchProviderResult> {
		if (query.categoryIds.length === 0) {
			return { items: [], total: 0 }
		}
		const queryTerms = this.tokenizer.tokenizeForQuery(query.query)
		if (queryTerms.length === 0) {
			return { items: [], total: 0 }
		}

		const tsquery = sql`plainto_tsquery('simple', ${queryTerms.join(' ')})`
		const conditions: SQL[] = [
			sql`${searchDocuments.searchVector} @@ ${tsquery}`,
			inArray(searchDocuments.categoryId, [...query.categoryIds]),
		]
		if (query.authorId !== undefined) {
			conditions.push(eq(searchDocuments.authorId, query.authorId))
		}
		if (query.threadsOnly) {
			conditions.push(eq(searchDocuments.opening, true))
		}
		const whereClause = and(...conditions)
		const rank = sql<number>`ts_rank_cd(${searchDocuments.searchVector}, ${tsquery})`

		const [totalRow] = await this.ctx.db
			.select({ value: count() })
			.from(searchDocuments)
			.where(whereClause)
		const total = totalRow?.value ?? 0
		if (total === 0) {
			return { items: [], total: 0 }
		}
		const rows = await this.ctx.db
			.select({
				postId: searchDocuments.postId,
				threadId: searchDocuments.threadId,
				categoryId: searchDocuments.categoryId,
				authorId: searchDocuments.authorId,
				opening: searchDocuments.opening,
				title: searchDocuments.title,
				plainBody: searchDocuments.plainBody,
				createdAt: searchDocuments.createdAt,
			})
			.from(searchDocuments)
			.where(whereClause)
			.orderBy(desc(rank), desc(searchDocuments.createdAt), desc(searchDocuments.postId))
			.limit(query.pageSize)
			.offset((query.page - 1) * query.pageSize)

		const snippetChars = this.ctx.config.snippetChars
		const items: SearchProviderHit[] = rows.map((row) => ({
			postId: row.postId,
			threadId: row.threadId,
			categoryId: row.categoryId,
			authorId: row.authorId,
			opening: row.opening,
			title: row.title,
			snippetHtml: buildSnippetHtml(row.plainBody, queryTerms, snippetChars),
			createdAt: row.createdAt.toISOString(),
		}))
		return { items, total }
	}
}

export default ForumSearchPlugin

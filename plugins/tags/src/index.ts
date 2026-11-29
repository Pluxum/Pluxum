import { failure, isEntityId, tagKey, tagsIn, TAG_NAME_MAX, type Principal } from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumCorePlugin, type ForumResult, type PostAfterWriteEvent } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import {
	and,
	asc,
	count,
	countDistinct,
	desc,
	eq,
	gte,
	inArray,
	like,
	notInArray,
	sql,
} from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import { tags, TagsDatabase, threadTags } from './database'
import { TagsWorkbench, type TagsStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

/** The extension's ID: its segment of the ext ingress and its key in `/meta`'s slots. */
export const TAGS_EXT_ID = 'forum-tags'
export const TAGS_POST_HOOK_ID = 'forum-tags.sync'

/** Threads per page of a topic. */
export const TAG_PAGE_SIZE = 20
/** How many topics the editor suggests, and the home page lists as hot. */
export const SUGGEST_LIMIT = 8
export const HOT_LIMIT = 10
/** Hot topics: those with the most threads active in this many days. */
export const HOT_DAYS = 7
const HOT_CACHE_MS = 60_000

/** A topic and how many threads the reader can see under it. */
export const TagSummary = Type.Object({
	name: Type.String(),
	threads: Type.Integer({ minimum: 0 }),
})
export type TagSummary = Static<typeof TagSummary>

export const TagList = Type.Object({ items: Type.Array(TagSummary) })
export type TagList = Static<typeof TagList>

/**
 * One page of a topic. The threads are the core's `RecentThreadDto`s, the same as the overview's;
 * the ingress does not check their shape again.
 */
export const TagPage = Type.Object({
	tag: TagSummary,
	items: Type.Array(Type.Unknown()),
	page: Type.Integer({ minimum: 1 }),
	pageSize: Type.Integer({ minimum: 1 }),
	total: Type.Integer({ minimum: 0 }),
})
export type TagPage = Static<typeof TagPage>

// GET inputs arrive as query strings.
const SuggestInput = Type.Object({ q: Type.String({ maxLength: TAG_NAME_MAX * 4 }) })
const TagPageInput = Type.Object({
	name: Type.String({ maxLength: TAG_NAME_MAX * 4 }),
	order: Type.Optional(Type.Union([Type.Literal('active'), Type.Literal('new')])),
	page: Type.Optional(Type.String({ maxLength: 6 })),
})

/** `%`, `_` and `\` match anything in LIKE; they stand for themselves here. */
function likeEscaped(text: string): string {
	return text.replaceAll(/[\\%_]/gu, (char) => `\\${char}`)
}

/**
 * Topics (话题). A thread's opening post (topic or note) that says `#话题#` files it under that
 * topic, at most `TAGS_PER_THREAD` of them; the editor writes the link `[#话题#](/tags/话题)` and
 * bare ones typed in source mode count too. Replies do not file their thread.
 *
 * Contributes:
 * - `uiSlots`: `#` suggestions in the editor (`composer.editor`) and 「热门话题」 beside the home
 *   feed (`home.sidebar`); the frontend's `/tags/:name` page shows only while this runs;
 * - `extActions` `GET /api/forum/ext/forum-tags/suggest?q=`, `hot` and `threads?name=&order=&page=`;
 * - `postHooks` (`forum-tags.sync`).
 *
 * Stopping it removes all of that; the rows stay stored, and posts written meanwhile are not read.
 */
// PGlite compiles its WASM module on first use, which can exceed the default start timeout.
@Plugin({ displayName: 'Pluxum Tags', startTimeoutMs: 30_000 })
export class ForumTagsPlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof TagsDatabase>
	private readonly hotCache = new Map<string, Readonly<{ at: number; items: TagSummary[] }>>()

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(TagsDatabase)
		this.ctx.effects.defer(
			this.core.registerUiSlots({ id: TAGS_EXT_ID, slots: ['composer.editor', 'home.sidebar'] }),
		)
		this.ctx.effects.defer(
			this.core.registerPostHook({
				id: TAGS_POST_HOOK_ID,
				afterWrite: (event) => this.sync(event),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: TAGS_EXT_ID,
				action: 'suggest',
				method: 'GET',
				login: false,
				input: SuggestInput,
				output: TagList,
				handle: async ({ principal, input }) =>
					Result.ok({ items: await this.suggest(principal, input.q) }),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: TAGS_EXT_ID,
				action: 'hot',
				method: 'GET',
				login: false,
				input: Type.Object({}),
				output: TagList,
				handle: async ({ principal }) => Result.ok({ items: await this.hot(principal) }),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: TAGS_EXT_ID,
				action: 'threads',
				method: 'GET',
				login: false,
				input: TagPageInput,
				output: TagPage,
				handle: ({ principal, input }) =>
					this.tagPage(principal, input.name, {
						order: input.order ?? 'active',
						page: Number.parseInt(input.page ?? '1', 10),
					}),
			}),
		)
		this.ctx.service(WorkbenchRef)?.publish(TagsWorkbench, {
			tags: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<TagsStatus> {
		const [[all], [threads]] = await this.database.read((db) =>
			Promise.all([
				db.select({ value: count() }).from(tags),
				db.select({ value: countDistinct(threadTags.threadId) }).from(threadTags),
			]),
		)
		return { tags: all?.value ?? 0, threads: threads?.value ?? 0 }
	}

	private async visibleCategoryIds(principal: Principal): Promise<string[]> {
		return (await this.core.listCategories(principal)).map((category) => category.id)
	}

	/**
	 * Topics whose name starts with `query` (then those containing it), with threads the reader
	 * can see, most used first. Topics only used where the reader cannot look are not offered.
	 */
	async suggest(principal: Principal, query: string): Promise<TagSummary[]> {
		const key = tagKey(query.trim().replace(/^#|#$/gu, ''))
		if (key === '') return this.hot(principal)
		const visible = await this.visibleCategoryIds(principal)
		if (visible.length === 0) return []
		const used = count(threadTags.threadId)
		const rows = await this.database.read((db) =>
			db
				.select({ name: tags.name, key: tags.key, threads: used })
				.from(tags)
				.innerJoin(threadTags, eq(threadTags.tagId, tags.id))
				.where(
					and(like(tags.key, `%${likeEscaped(key)}%`), inArray(threadTags.categoryId, visible)),
				)
				.groupBy(tags.id, tags.name, tags.key)
				.orderBy(sql`(${tags.key} like ${`${likeEscaped(key)}%`}) desc`, desc(used), asc(tags.key))
				.limit(SUGGEST_LIMIT),
		)
		return rows.map(({ name, threads }) => ({ name, threads }))
	}

	/**
	 * The topics with the most threads the reader can see that were active in the last
	 * `HOT_DAYS` days. Cached for a minute per set of visible categories.
	 */
	async hot(principal: Principal): Promise<TagSummary[]> {
		const visible = await this.visibleCategoryIds(principal)
		if (visible.length === 0) return []
		const cacheKey = visible.join(',')
		const cached = this.hotCache.get(cacheKey)
		if (cached !== undefined && Date.now() - cached.at < HOT_CACHE_MS) return cached.items
		const since = new Date(Date.now() - HOT_DAYS * 86_400_000)
		const used = count(threadTags.threadId)
		const rows = await this.database.read((db) =>
			db
				.select({ name: tags.name, threads: used })
				.from(threadTags)
				.innerJoin(tags, eq(tags.id, threadTags.tagId))
				.where(and(inArray(threadTags.categoryId, visible), gte(threadTags.lastPostAt, since)))
				.groupBy(tags.id, tags.name)
				.orderBy(desc(used), desc(sql`max(${threadTags.lastPostAt})`))
				.limit(HOT_LIMIT),
		)
		// A handful of reader groups at most; old entries are simply replaced.
		if (this.hotCache.size > 32) this.hotCache.clear()
		this.hotCache.set(cacheKey, { at: Date.now(), items: rows })
		return rows
	}

	/** One page of the threads filed under a topic that the reader may see. */
	async tagPage(
		principal: Principal,
		name: string,
		request: Readonly<{ order: 'active' | 'new'; page: number }>,
	): Promise<ForumResult<TagPage>> {
		const key = tagKey(name.trim())
		const page = Number.isSafeInteger(request.page) && request.page > 0 ? request.page : 1
		const [tag] = await this.database.read((db) =>
			db.select({ id: tags.id, name: tags.name }).from(tags).where(eq(tags.key, key)),
		)
		if (tag === undefined || key === '') {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'tag' }))
		}
		const visible = await this.visibleCategoryIds(principal)
		const where = and(
			eq(threadTags.tagId, tag.id),
			visible.length === 0 ? sql`false` : inArray(threadTags.categoryId, visible),
		)
		const order =
			request.order === 'new'
				? [desc(threadTags.threadCreatedAt), desc(threadTags.threadId)]
				: [desc(threadTags.lastPostAt), desc(threadTags.threadId)]
		const { total, ids } = await this.database.read(async (db) => {
			const [counted] = await db.select({ value: count() }).from(threadTags).where(where)
			const rows = await db
				.select({ threadId: threadTags.threadId })
				.from(threadTags)
				.where(where)
				.orderBy(...order)
				.limit(TAG_PAGE_SIZE)
				.offset((page - 1) * TAG_PAGE_SIZE)
			return { total: counted?.value ?? 0, ids: rows.map((row) => row.threadId) }
		})
		const items = await this.core.getThreadSummaries(principal, ids)
		return Result.ok({
			tag: { name: tag.name, threads: total },
			items,
			page,
			pageSize: TAG_PAGE_SIZE,
			total,
		})
	}

	/** Keeps the rows in step with what each opening post says and where its thread is. */
	private async sync(event: PostAfterWriteEvent): Promise<void> {
		switch (event.kind) {
			case 'thread.created':
				await this.file(event.threadId, event.body, {
					categoryId: event.categoryId,
					threadCreatedAt: new Date(event.createdAt),
					lastPostAt: new Date(event.createdAt),
				})
				return
			case 'post.updated': {
				if (!event.opening) return
				const [summary] = await this.core.getThreadSummaries(event.principal, [event.threadId])
				await this.file(event.threadId, event.body, {
					categoryId: event.categoryId,
					threadCreatedAt: new Date(event.createdAt),
					lastPostAt: new Date(summary?.lastPostAt ?? event.createdAt),
				})
				return
			}
			case 'thread.updated':
				if (event.categoryId === event.previousCategoryId) return
				await this.database.transaction((tx) =>
					tx
						.update(threadTags)
						.set({ categoryId: event.categoryId })
						.where(eq(threadTags.threadId, event.threadId)),
				)
				return
			case 'post.created':
				await this.database.transaction((tx) =>
					tx
						.update(threadTags)
						.set({ lastPostAt: new Date(event.createdAt) })
						.where(eq(threadTags.threadId, event.threadId)),
				)
				return
			case 'thread.deleted':
				await this.database.transaction((tx) =>
					tx.delete(threadTags).where(eq(threadTags.threadId, event.threadId)),
				)
				return
			default:
		}
	}

	/** Replaces a thread's topics with those its opening post names now. */
	private async file(
		threadId: string,
		body: string,
		facts: Readonly<{ categoryId: string; threadCreatedAt: Date; lastPostAt: Date }>,
	): Promise<void> {
		if (!isEntityId(threadId)) return
		const names = tagsIn(body)
		await this.database.transaction(async (tx) => {
			// The names are distinct by key, so one upsert can take them all.
			const rows =
				names.length === 0
					? []
					: await tx
							.insert(tags)
							.values(names.map((name) => ({ key: tagKey(name), name })))
							.onConflictDoUpdate({ target: tags.key, set: { lastUsedAt: new Date() } })
							.returning({ id: tags.id })
			const ids = rows.map((row) => row.id)
			await tx
				.delete(threadTags)
				.where(
					ids.length === 0
						? eq(threadTags.threadId, threadId)
						: and(eq(threadTags.threadId, threadId), notInArray(threadTags.tagId, ids)),
				)
			if (ids.length === 0) return
			await tx
				.insert(threadTags)
				.values(ids.map((tagId) => ({ threadId, tagId, ...facts })))
				.onConflictDoUpdate({
					target: [threadTags.threadId, threadTags.tagId],
					set: { categoryId: facts.categoryId },
				})
		})
		this.hotCache.clear()
	}
}

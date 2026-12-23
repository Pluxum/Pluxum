import type { ForumApiService, ForumResult, PostAfterWriteEvent } from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import { failure, isEntityId, noticeDetail, noticeFields, type Principal } from '@pluxum/domain'
import { definePlugin, deterministicUuid } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, asc, count, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { migrationsDirOf } from '../migrations-dir.ts'
import { collectionFollows, collectionItems, collections, collectionsTables } from './database.ts'

export { collectionsSchema, collectionsTables, type CollectionsTables } from './database.ts'

export const COLLECTIONS_MIGRATIONS_DIR = migrationsDirOf('collections')

/** The extension's ID: its segment of the ext ingress and its key in `/meta`'s slots. */
export const COLLECTIONS_EXT_ID = 'forum-collections'
export const COLLECTIONS_POST_HOOK_ID = 'forum-collections.sync'

export const COLLECTIONS_PER_USER = 50
export const ITEMS_PER_COLLECTION = 1000
export const NAME_MAX = 30
export const DESCRIPTION_MAX = 200
/** Threads per page of a collection. */
export const COLLECTION_PAGE_SIZE = 20
/** At most this many followers hear about one new thread. */
const NOTIFY_MAX = 500

const Owner = z.object({ id: z.string(), handle: z.string(), displayName: z.string() })

/** A collection as lists show it. */
export const CollectionSummary = z.object({
	id: z.string(),
	name: z.string(),
	description: z.string(),
	public: z.boolean(),
	items: z.number().int().min(0),
	followers: z.number().int().min(0),
	updatedAt: z.string(),
})
export type CollectionSummary = z.infer<typeof CollectionSummary>

/** One of the reader's own collections in the 「收藏到…」 dialog: whether it holds the thread. */
export const OwnCollection = z.object({
	id: z.string(),
	name: z.string(),
	public: z.boolean(),
	items: z.number().int().min(0),
	contains: z.boolean(),
})
export type OwnCollection = z.infer<typeof OwnCollection>

export const CollectionDetail = CollectionSummary.extend({
	owner: Owner.nullable(),
	mine: z.boolean(),
	followed: z.boolean(),
})
export type CollectionDetail = z.infer<typeof CollectionDetail>

/**
 * One page of a collection. The threads are the core's `RecentThreadDto`s, the same as the
 * overview's; the ingress does not check their shape again.
 */
export const CollectionPage = z.object({
	collection: CollectionDetail,
	items: z.array(z.unknown()),
	page: z.number().int().min(1),
	pageSize: z.number().int().min(1),
	total: z.number().int().min(0),
})
export type CollectionPage = z.infer<typeof CollectionPage>

const Id = z.string().max(64)
// GET inputs arrive as query strings.
const MineInput = z.object({ threadId: Id.optional() })
const OfUserInput = z.object({ user: Id })
const GetInput = z.object({ id: Id, page: z.string().max(6).optional() })
const CreateInput = z.object({
	name: z.string().max(NAME_MAX * 4),
	description: z
		.string()
		.max(DESCRIPTION_MAX * 4)
		.optional(),
	public: z.boolean().optional(),
	/** A thread to put in it right away (the 「收藏到…」 dialog creates and saves in one step). */
	threadId: Id.optional(),
})
const UpdateInput = z.object({
	id: Id,
	name: z
		.string()
		.max(NAME_MAX * 4)
		.optional(),
	description: z
		.string()
		.max(DESCRIPTION_MAX * 4)
		.optional(),
	public: z.boolean().optional(),
})
const SaveInput = z.object({ collectionId: Id, threadId: Id, on: z.boolean() })
const FollowInput = z.object({ id: Id, on: z.boolean() })
const Deleted = z.object({ id: z.string(), deleted: z.boolean() })
const Saved = z.object({ id: z.string(), contains: z.boolean(), items: z.number().int() })
const Followed = z.object({
	id: z.string(),
	followed: z.boolean(),
	followers: z.number().int(),
})

type Row = typeof collections.$inferSelect

/** How often one member may change collections: every added thread can notify many followers. */
const WRITE_RATE = { limit: 30, windowSeconds: 60 }

/** A UUID (version 8, name-based) for the notice that a followed collection got a thread. */
export function collectionNoticeId(collectionId: string, threadId: string, userId: string): string {
	return deterministicUuid(`collection:${collectionId}:${threadId}:${userId}`)
}

/** Trimmed text of at most `max` characters, or the reason it is not one. */
function checkedText(
	raw: string,
	field: 'collection_name' | 'collection_description',
	max: number,
	allowEmpty: boolean,
): ForumResult<string> {
	const text = raw.replaceAll(/\s+/gu, ' ').trim()
	if (!allowEmpty && text === '') return Result.err(failure('invalid', 'field.empty', { field }))
	if (Array.from(text).length > max) {
		return Result.err(failure('invalid', 'field.too_long', { field, max }))
	}
	return Result.ok(text)
}

const notFound = () =>
	Result.err(failure('not_found', 'entity.not_found', { entity: 'collection' }))

/**
 * Public collections (收藏夹). A member gathers threads into named lists, public or private;
 * others can follow a public one and are told when it gets a new thread.
 *
 * Contributes:
 * - `uiSlots`: 「收藏到…」 in the opening post's menu (`post.actions`) and the member's collections
 *   on their profile (`user.profile.tabs`); the frontend's `/collections/:id` page shows only
 *   while this runs;
 * - `extActions` under `/api/forum/ext/forum-collections/`: `mine`, `of-user`, `get` (reads) and
 *   `create`, `update`, `delete`, `save`, `follow` (writes);
 * - a `collection.updated` notice to followers;
 * - `postHooks` (`forum-collections.sync`): moves and deletions of threads.
 */
export class ForumCollectionsPlugin extends definePlugin({
	id: 'collections',
	inject: ['forum', 'api'],
	database: collectionsTables,
}) {
	override setup(): void {
		const forum: ForumApi = this.forum
		const api: ForumApiService = this.api

		forum.registerUserRemoval({
			id: `${COLLECTIONS_EXT_ID}.removal`,
			remove: async ({ userId }) => {
				await this.ctx.db.transaction(async (tx) => {
					const owned = tx
						.select({ id: collections.id })
						.from(collections)
						.where(eq(collections.ownerId, userId))
					await tx.delete(collectionItems).where(inArray(collectionItems.collectionId, owned))
					await tx
						.delete(collectionFollows)
						.where(
							or(
								inArray(collectionFollows.collectionId, owned),
								eq(collectionFollows.userId, userId),
							),
						)
					await tx.delete(collections).where(eq(collections.ownerId, userId))
				})
			},
		})
		forum.registerPermissions({
			id: COLLECTIONS_EXT_ID,
			label: '收藏夹',
			nodes: [
				{
					node: 'collections.create',
					label: '创建收藏夹',
					description: '创建和管理自己的收藏夹',
					default: 'member',
					contextual: false,
				},
			],
		})
		forum.registerUiSlots({
			id: COLLECTIONS_EXT_ID,
			slots: ['post.actions', 'user.profile.tabs'],
		})
		forum.registerPostHook({
			id: COLLECTIONS_POST_HOOK_ID,
			afterWrite: (event) => this.sync(event),
		})

		api.registerExtAction({
			extId: COLLECTIONS_EXT_ID,
			action: 'mine',
			method: 'GET',
			login: true,
			input: MineInput,
			output: z.object({ items: z.array(OwnCollection) }),
			handle: async ({ principal, input }) =>
				Result.ok({ items: await this.mine(principal, input.threadId ?? null) }),
		})
		api.registerExtAction({
			extId: COLLECTIONS_EXT_ID,
			action: 'of-user',
			method: 'GET',
			login: false,
			input: OfUserInput,
			output: z.object({ items: z.array(CollectionSummary) }),
			handle: ({ principal, input }) => this.ofUser(principal, input.user),
		})
		api.registerExtAction({
			extId: COLLECTIONS_EXT_ID,
			action: 'get',
			method: 'GET',
			login: false,
			input: GetInput,
			output: CollectionPage,
			handle: ({ principal, input }) =>
				this.collectionPage(principal, input.id, Number.parseInt(input.page ?? '1', 10)),
		})
		api.registerExtAction({
			extId: COLLECTIONS_EXT_ID,
			action: 'create',
			method: 'POST',
			login: true,
			rate: WRITE_RATE,
			input: CreateInput,
			output: CollectionSummary,
			handle: ({ principal, input }) => this.create(principal, input),
		})
		api.registerExtAction({
			extId: COLLECTIONS_EXT_ID,
			action: 'update',
			method: 'POST',
			login: true,
			rate: WRITE_RATE,
			input: UpdateInput,
			output: CollectionSummary,
			handle: ({ principal, input }) => this.update(principal, input),
		})
		api.registerExtAction({
			extId: COLLECTIONS_EXT_ID,
			action: 'delete',
			method: 'POST',
			login: true,
			rate: WRITE_RATE,
			input: z.object({ id: Id }),
			output: Deleted,
			handle: ({ principal, input }) => this.remove(principal, input.id),
		})
		api.registerExtAction({
			extId: COLLECTIONS_EXT_ID,
			action: 'save',
			method: 'POST',
			login: true,
			rate: WRITE_RATE,
			input: SaveInput,
			output: Saved,
			handle: ({ principal, input }) =>
				this.save(principal, input.collectionId, input.threadId, input.on),
		})
		api.registerExtAction({
			extId: COLLECTIONS_EXT_ID,
			action: 'follow',
			method: 'POST',
			login: true,
			rate: { ...WRITE_RATE, bucket: 'follows' },
			input: FollowInput,
			output: Followed,
			handle: ({ principal, input }) => this.follow(principal, input.id, input.on),
		})
	}

	/**
	 * Item and follower counts of the given collections. With `reader`, only the items in categories
	 * the reader may see: a larger number would tell that there are threads they cannot.
	 */
	private async countsOf(
		ids: readonly string[],
		reader?: Principal,
	): Promise<Map<string, Readonly<{ items: number; followers: number }>>> {
		if (ids.length === 0) return new Map()
		const visible = reader && (await this.forum.listCategories(reader)).map((c) => c.id)
		const [items, followers] = await Promise.all([
			this.ctx.db
				.select({ id: collectionItems.collectionId, value: count() })
				.from(collectionItems)
				.where(
					and(
						inArray(collectionItems.collectionId, [...ids]),
						visible && inArray(collectionItems.categoryId, visible),
					),
				)
				.groupBy(collectionItems.collectionId),
			this.ctx.db
				.select({ id: collectionFollows.collectionId, value: count() })
				.from(collectionFollows)
				.where(inArray(collectionFollows.collectionId, [...ids]))
				.groupBy(collectionFollows.collectionId),
		])
		const itemCount = new Map(items.map((row) => [row.id, row.value]))
		const followerCount = new Map(followers.map((row) => [row.id, row.value]))
		return new Map(
			ids.map((id) => [
				id,
				{ items: itemCount.get(id) ?? 0, followers: followerCount.get(id) ?? 0 },
			]),
		)
	}

	private async summariesOf(rows: readonly Row[], reader: Principal): Promise<CollectionSummary[]> {
		const counts = await this.countsOf(
			rows.map((row) => row.id),
			reader,
		)
		return rows.map((row) => ({
			id: row.id,
			name: row.name,
			description: row.description,
			public: row.public,
			items: counts.get(row.id)?.items ?? 0,
			followers: counts.get(row.id)?.followers ?? 0,
			updatedAt: row.updatedAt.toISOString(),
		}))
	}

	/** A collection the principal may see: any public one, or one of their own. */
	private async visible(principal: Principal, id: string): Promise<Row | null> {
		if (!isEntityId(id)) return null
		const [row] = await this.ctx.db.select().from(collections).where(eq(collections.id, id))
		if (row === undefined) return null
		return row.public || row.ownerId === principal.userId ? row : null
	}

	/** One of the principal's own collections. */
	private async owned(principal: Principal, id: string): Promise<Row | null> {
		const row = await this.visible(principal, id)
		return row !== null && row.ownerId === principal.userId ? row : null
	}

	/** The principal's collections, newest first, and whether each holds `threadId`. */
	async mine(principal: Principal, threadId: string | null): Promise<OwnCollection[]> {
		if (principal.userId === null) return []
		const ownerId = principal.userId
		const rows = await this.ctx.db
			.select()
			.from(collections)
			.where(eq(collections.ownerId, ownerId))
			.orderBy(desc(collections.updatedAt))
		const held =
			threadId === null || !isEntityId(threadId) || rows.length === 0
				? []
				: await this.ctx.db
						.select({ id: collectionItems.collectionId })
						.from(collectionItems)
						.where(
							and(
								eq(collectionItems.threadId, threadId),
								inArray(
									collectionItems.collectionId,
									rows.map((row) => row.id),
								),
							),
						)
		const holding = new Set(held.map((row) => row.id))
		const counts = await this.countsOf(
			rows.map((row) => row.id),
			principal,
		)
		return rows.map((row) => ({
			id: row.id,
			name: row.name,
			public: row.public,
			items: counts.get(row.id)?.items ?? 0,
			contains: holding.has(row.id),
		}))
	}

	/** A member's collections: the public ones, or all of them for the member themselves. */
	async ofUser(
		principal: Principal,
		userRef: string,
	): Promise<ForumResult<Readonly<{ items: CollectionSummary[] }>>> {
		const user = await this.forum.getUser(userRef, principal)
		if (user.isErr()) return Result.err(user.error)
		const self = user.value.id === principal.userId
		const rows = await this.ctx.db
			.select()
			.from(collections)
			.where(
				self
					? eq(collections.ownerId, user.value.id)
					: and(eq(collections.ownerId, user.value.id), eq(collections.public, true)),
			)
			.orderBy(desc(collections.updatedAt))
		return Result.ok({ items: await this.summariesOf(rows, principal) })
	}

	/** One page of a collection, newest additions first, of the threads the reader may see. */
	async collectionPage(
		principal: Principal,
		id: string,
		requestedPage: number,
	): Promise<ForumResult<CollectionPage>> {
		const row = await this.visible(principal, id)
		if (row === null) return notFound()
		const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1
		const visibleCategories = (await this.forum.listCategories(principal)).map((c) => c.id)
		const where = and(
			eq(collectionItems.collectionId, row.id),
			visibleCategories.length === 0
				? sql`false`
				: inArray(collectionItems.categoryId, visibleCategories),
		)
		const [[counted], found, followRows] = await Promise.all([
			this.ctx.db.select({ value: count() }).from(collectionItems).where(where),
			this.ctx.db
				.select({ threadId: collectionItems.threadId })
				.from(collectionItems)
				.where(where)
				.orderBy(desc(collectionItems.addedAt), asc(collectionItems.threadId))
				.limit(COLLECTION_PAGE_SIZE)
				.offset((page - 1) * COLLECTION_PAGE_SIZE),
			principal.userId === null
				? Promise.resolve([])
				: this.ctx.db
						.select({ id: collectionFollows.collectionId })
						.from(collectionFollows)
						.where(
							and(
								eq(collectionFollows.collectionId, row.id),
								eq(collectionFollows.userId, principal.userId),
							),
						),
		])
		const total = counted?.value ?? 0
		const ids = found.map((item) => item.threadId)
		const followed = followRows[0] !== undefined
		const [summary] = await this.summariesOf([row], principal)
		const owner = await this.forum.getUser(row.ownerId)
		const items = await this.forum.getThreadSummaries(principal, ids)
		return Result.ok({
			collection: {
				...summary,
				owner: owner.isOk()
					? { id: owner.value.id, handle: owner.value.handle, displayName: owner.value.displayName }
					: null,
				mine: row.ownerId === principal.userId,
				followed,
			},
			items,
			page,
			pageSize: COLLECTION_PAGE_SIZE,
			total,
		})
	}

	async create(
		principal: Principal,
		input: z.infer<typeof CreateInput>,
	): Promise<ForumResult<CollectionSummary>> {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!this.forum.can(principal, 'collections.create')) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		const ownerId = principal.userId
		const name = checkedText(input.name, 'collection_name', NAME_MAX, false)
		if (name.isErr()) return Result.err(name.error)
		const description = checkedText(
			input.description ?? '',
			'collection_description',
			DESCRIPTION_MAX,
			true,
		)
		if (description.isErr()) return Result.err(description.error)
		const [owned] = await this.ctx.db
			.select({ value: count() })
			.from(collections)
			.where(eq(collections.ownerId, ownerId))
		if ((owned?.value ?? 0) >= COLLECTIONS_PER_USER) {
			return Result.err(failure('invalid', 'collections.limit', { max: COLLECTIONS_PER_USER }))
		}
		const [row] = await this.ctx.db
			.insert(collections)
			.values({
				ownerId,
				name: name.value,
				description: description.value,
				public: input.public ?? true,
			})
			.returning()
		if (row === undefined) return notFound()
		if (input.threadId !== undefined) {
			const saved = await this.save(principal, row.id, input.threadId, true)
			if (saved.isErr()) {
				await this.ctx.db.delete(collections).where(eq(collections.id, row.id))
				return Result.err(saved.error)
			}
		}
		const [summary] = await this.summariesOf([row], principal)
		return Result.ok(summary)
	}

	async update(
		principal: Principal,
		input: z.infer<typeof UpdateInput>,
	): Promise<ForumResult<CollectionSummary>> {
		const row = await this.owned(principal, input.id)
		if (row === null) return notFound()
		const name =
			input.name === undefined
				? Result.ok(row.name)
				: checkedText(input.name, 'collection_name', NAME_MAX, false)
		if (name.isErr()) return Result.err(name.error)
		const description =
			input.description === undefined
				? Result.ok(row.description)
				: checkedText(input.description, 'collection_description', DESCRIPTION_MAX, true)
		if (description.isErr()) return Result.err(description.error)
		const [updated] = await this.ctx.db
			.update(collections)
			.set({
				name: name.value,
				description: description.value,
				public: input.public ?? row.public,
				updatedAt: new Date(),
			})
			.where(eq(collections.id, row.id))
			.returning()
		const [summary] = await this.summariesOf([updated ?? row], principal)
		return Result.ok(summary)
	}

	async remove(
		principal: Principal,
		id: string,
	): Promise<ForumResult<Readonly<{ id: string; deleted: boolean }>>> {
		const row = await this.owned(principal, id)
		if (row === null) return notFound()
		await this.ctx.db.transaction(async (tx) => {
			await tx.delete(collectionItems).where(eq(collectionItems.collectionId, row.id))
			await tx.delete(collectionFollows).where(eq(collectionFollows.collectionId, row.id))
			await tx.delete(collections).where(eq(collections.id, row.id))
		})
		return Result.ok({ id: row.id, deleted: true })
	}

	/** Puts a thread the principal can see into one of their collections, or takes it out. */
	async save(
		principal: Principal,
		collectionId: string,
		threadId: string,
		on: boolean,
	): Promise<ForumResult<Readonly<{ id: string; contains: boolean; items: number }>>> {
		const row = await this.owned(principal, collectionId)
		if (row === null) return notFound()
		const itemsOf = async (reader?: Principal) =>
			(await this.countsOf([row.id], reader)).get(row.id)?.items ?? 0
		if (!on) {
			if (isEntityId(threadId)) {
				await this.ctx.db
					.delete(collectionItems)
					.where(
						and(eq(collectionItems.collectionId, row.id), eq(collectionItems.threadId, threadId)),
					)
			}
			return Result.ok({ id: row.id, contains: false, items: await itemsOf(principal) })
		}
		const thread = await this.forum.locateThread(principal, threadId)
		if (thread.isErr()) return Result.err(thread.error)
		const categoryId = thread.value.resource.categoryId
		if (categoryId === undefined) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'thread' }))
		}
		if ((await itemsOf()) >= ITEMS_PER_COLLECTION) {
			return Result.err(failure('invalid', 'collections.full', { max: ITEMS_PER_COLLECTION }))
		}
		const added = await this.ctx.db.transaction(async (tx) => {
			const inserted = await tx
				.insert(collectionItems)
				.values({ collectionId: row.id, threadId: thread.value.threadId, categoryId })
				.onConflictDoNothing()
				.returning({ threadId: collectionItems.threadId })
			if (inserted.length > 0) {
				await tx
					.update(collections)
					.set({ updatedAt: new Date() })
					.where(eq(collections.id, row.id))
			}
			return inserted.length > 0
		})
		if (added && row.public) {
			await this.notifyFollowers(row, thread.value.threadId, thread.value.threadRef)
		}
		return Result.ok({ id: row.id, contains: true, items: await itemsOf(principal) })
	}

	async follow(
		principal: Principal,
		id: string,
		on: boolean,
	): Promise<ForumResult<Readonly<{ id: string; followed: boolean; followers: number }>>> {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const userId = principal.userId
		const followersOf = async (collectionId: string) =>
			(await this.countsOf([collectionId])).get(collectionId)?.followers ?? 0
		if (!on) {
			// Leaving needs no sight of the collection: it may have turned private since.
			if (!isEntityId(id)) return notFound()
			const left = await this.ctx.db
				.delete(collectionFollows)
				.where(and(eq(collectionFollows.collectionId, id), eq(collectionFollows.userId, userId)))
				.returning({ id: collectionFollows.collectionId })
			if (left.length === 0 && (await this.visible(principal, id)) === null) return notFound()
			return Result.ok({ id, followed: false, followers: await followersOf(id) })
		}
		const row = await this.visible(principal, id)
		if (row === null || !row.public) return notFound()
		if (row.ownerId === userId) return Result.err(failure('invalid', 'collections.follow_own'))
		await this.ctx.db
			.insert(collectionFollows)
			.values({ collectionId: row.id, userId })
			.onConflictDoNothing()
		return Result.ok({ id: row.id, followed: true, followers: await followersOf(row.id) })
	}

	/** Tells the followers of a public collection, who can see the thread, that it got one more. */
	private async notifyFollowers(row: Row, threadId: string, threadRef: string): Promise<void> {
		try {
			const followers = await this.ctx.db
				.select({ userId: collectionFollows.userId })
				.from(collectionFollows)
				.where(eq(collectionFollows.collectionId, row.id))
				.orderBy(desc(collectionFollows.createdAt))
				.limit(NOTIFY_MAX)
			if (followers.length === 0) return
			const actor = await this.forum.getUser(row.ownerId)
			if (actor.isErr()) return
			const detail = noticeDetail('notice.collection', {
				actor: actor.value.displayName,
				name: row.name,
			})
			await Promise.all(
				followers.map(async ({ userId }) => {
					const viewer = await this.forum.principalOf(userId)
					if ((await this.forum.locateThread(viewer, threadId)).isErr()) return
					await this.forum.deliverNotification({
						// One notice per follower and thread, however often it is taken out and put back.
						id: collectionNoticeId(row.id, threadId, userId),
						recipientId: userId,
						kind: 'collection.updated',
						...noticeFields(detail),
						path: `/collections/${row.id}`,
						threadId,
						actor: actor.value,
						createdAt: new Date().toISOString(),
					})
				}),
			)
			this.ctx.log.debug('told collection followers', { collectionId: row.id, threadRef })
		} catch (error) {
			// The thread is saved; a notice that cannot go out is not worth failing it for.
			this.ctx.log.error('could not tell collection followers', { error, collectionId: row.id })
		}
	}

	/** Keeps items in step with where their threads are, and drops deleted threads. */
	private async sync(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind === 'thread.updated' && event.categoryId !== event.previousCategoryId) {
			await this.ctx.db
				.update(collectionItems)
				.set({ categoryId: event.categoryId })
				.where(eq(collectionItems.threadId, event.threadId))
		} else if (event.kind === 'thread.deleted') {
			await this.ctx.db.delete(collectionItems).where(eq(collectionItems.threadId, event.threadId))
		}
	}
}

export default ForumCollectionsPlugin

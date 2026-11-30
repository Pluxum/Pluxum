import { createHash } from 'node:crypto'
import { failure, isEntityId, noticeDetail, type Principal } from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumCorePlugin, type ForumResult, type PostAfterWriteEvent } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import { and, asc, count, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import { collectionFollows, collectionItems, collections, CollectionsDatabase } from './database'
import { CollectionsWorkbench, type CollectionsStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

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

const Owner = Type.Object({ id: Type.String(), handle: Type.String(), displayName: Type.String() })

/** A collection as lists show it. */
export const CollectionSummary = Type.Object({
	id: Type.String(),
	name: Type.String(),
	description: Type.String(),
	public: Type.Boolean(),
	items: Type.Integer({ minimum: 0 }),
	followers: Type.Integer({ minimum: 0 }),
	updatedAt: Type.String(),
})
export type CollectionSummary = Static<typeof CollectionSummary>

/** One of the reader's own collections in the 「收藏到…」 dialog: whether it holds the thread. */
export const OwnCollection = Type.Object({
	id: Type.String(),
	name: Type.String(),
	public: Type.Boolean(),
	items: Type.Integer({ minimum: 0 }),
	contains: Type.Boolean(),
})
export type OwnCollection = Static<typeof OwnCollection>

export const CollectionDetail = Type.Object({
	...CollectionSummary.properties,
	owner: Type.Union([Owner, Type.Null()]),
	mine: Type.Boolean(),
	followed: Type.Boolean(),
})
export type CollectionDetail = Static<typeof CollectionDetail>

/**
 * One page of a collection. The threads are the core's `RecentThreadDto`s, the same as the
 * overview's; the ingress does not check their shape again.
 */
export const CollectionPage = Type.Object({
	collection: CollectionDetail,
	items: Type.Array(Type.Unknown()),
	page: Type.Integer({ minimum: 1 }),
	pageSize: Type.Integer({ minimum: 1 }),
	total: Type.Integer({ minimum: 0 }),
})
export type CollectionPage = Static<typeof CollectionPage>

const Id = Type.String({ maxLength: 64 })
// GET inputs arrive as query strings.
const MineInput = Type.Object({ threadId: Type.Optional(Id) })
const OfUserInput = Type.Object({ user: Id })
const GetInput = Type.Object({ id: Id, page: Type.Optional(Type.String({ maxLength: 6 })) })
const CreateInput = Type.Object({
	name: Type.String({ maxLength: NAME_MAX * 4 }),
	description: Type.Optional(Type.String({ maxLength: DESCRIPTION_MAX * 4 })),
	public: Type.Optional(Type.Boolean()),
	/** A thread to put in it right away (the 「收藏到…」 dialog creates and saves in one step). */
	threadId: Type.Optional(Id),
})
const UpdateInput = Type.Object({
	id: Id,
	name: Type.Optional(Type.String({ maxLength: NAME_MAX * 4 })),
	description: Type.Optional(Type.String({ maxLength: DESCRIPTION_MAX * 4 })),
	public: Type.Optional(Type.Boolean()),
})
const SaveInput = Type.Object({ collectionId: Id, threadId: Id, on: Type.Boolean() })
const FollowInput = Type.Object({ id: Id, on: Type.Boolean() })
const Deleted = Type.Object({ id: Type.String(), deleted: Type.Boolean() })
const Saved = Type.Object({ id: Type.String(), contains: Type.Boolean(), items: Type.Integer() })
const Followed = Type.Object({
	id: Type.String(),
	followed: Type.Boolean(),
	followers: Type.Integer(),
})

type Row = typeof collections.$inferSelect

/** A UUID (version 8, name-based) for the notice that a followed collection got a thread. */
export function collectionNoticeId(collectionId: string, threadId: string, userId: string): string {
	const hex = createHash('sha256')
		.update(`collection:${collectionId}:${threadId}:${userId}`)
		.digest('hex')
	const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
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
// PGlite compiles its WASM module on first use, which can exceed the default start timeout.
@Plugin({ displayName: 'Pluxum Collections', startTimeoutMs: 30_000 })
export class ForumCollectionsPlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof CollectionsDatabase>

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(CollectionsDatabase)
		this.ctx.effects.defer(
			this.core.registerUserRemoval({
				id: `${COLLECTIONS_EXT_ID}.removal`,
				remove: async ({ userId }) => {
					await this.database.transaction(async (tx) => {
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
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPermissions({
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
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: COLLECTIONS_EXT_ID,
				slots: ['post.actions', 'user.profile.tabs'],
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPostHook({
				id: COLLECTIONS_POST_HOOK_ID,
				afterWrite: (event) => this.sync(event),
			}),
		)
		const register = this.api.registerExtAction.bind(this.api)
		this.ctx.effects.defer(
			register({
				extId: COLLECTIONS_EXT_ID,
				action: 'mine',
				method: 'GET',
				login: true,
				input: MineInput,
				output: Type.Object({ items: Type.Array(OwnCollection) }),
				handle: async ({ principal, input }) =>
					Result.ok({ items: await this.mine(principal, input.threadId ?? null) }),
			}),
		)
		this.ctx.effects.defer(
			register({
				extId: COLLECTIONS_EXT_ID,
				action: 'of-user',
				method: 'GET',
				login: false,
				input: OfUserInput,
				output: Type.Object({ items: Type.Array(CollectionSummary) }),
				handle: ({ principal, input }) => this.ofUser(principal, input.user),
			}),
		)
		this.ctx.effects.defer(
			register({
				extId: COLLECTIONS_EXT_ID,
				action: 'get',
				method: 'GET',
				login: false,
				input: GetInput,
				output: CollectionPage,
				handle: ({ principal, input }) =>
					this.collectionPage(principal, input.id, Number.parseInt(input.page ?? '1', 10)),
			}),
		)
		this.ctx.effects.defer(
			register({
				extId: COLLECTIONS_EXT_ID,
				action: 'create',
				method: 'POST',
				login: true,
				input: CreateInput,
				output: CollectionSummary,
				handle: ({ principal, input }) => this.create(principal, input),
			}),
		)
		this.ctx.effects.defer(
			register({
				extId: COLLECTIONS_EXT_ID,
				action: 'update',
				method: 'POST',
				login: true,
				input: UpdateInput,
				output: CollectionSummary,
				handle: ({ principal, input }) => this.update(principal, input),
			}),
		)
		this.ctx.effects.defer(
			register({
				extId: COLLECTIONS_EXT_ID,
				action: 'delete',
				method: 'POST',
				login: true,
				input: Type.Object({ id: Id }),
				output: Deleted,
				handle: ({ principal, input }) => this.remove(principal, input.id),
			}),
		)
		this.ctx.effects.defer(
			register({
				extId: COLLECTIONS_EXT_ID,
				action: 'save',
				method: 'POST',
				login: true,
				input: SaveInput,
				output: Saved,
				handle: ({ principal, input }) =>
					this.save(principal, input.collectionId, input.threadId, input.on),
			}),
		)
		this.ctx.effects.defer(
			register({
				extId: COLLECTIONS_EXT_ID,
				action: 'follow',
				method: 'POST',
				login: true,
				input: FollowInput,
				output: Followed,
				handle: ({ principal, input }) => this.follow(principal, input.id, input.on),
			}),
		)
		this.ctx.service(WorkbenchRef)?.publish(CollectionsWorkbench, {
			collections: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<CollectionsStatus> {
		const [[all], [publicOnes], [items], [follows]] = await this.database.read((db) =>
			Promise.all([
				db.select({ value: count() }).from(collections),
				db.select({ value: count() }).from(collections).where(eq(collections.public, true)),
				db.select({ value: count() }).from(collectionItems),
				db.select({ value: count() }).from(collectionFollows),
			]),
		)
		return {
			collections: all?.value ?? 0,
			public: publicOnes?.value ?? 0,
			items: items?.value ?? 0,
			follows: follows?.value ?? 0,
		}
	}

	/** Item and follower counts of the given collections. */
	private async countsOf(
		ids: readonly string[],
	): Promise<Map<string, Readonly<{ items: number; followers: number }>>> {
		if (ids.length === 0) return new Map()
		const [items, followers] = await this.database.read((db) =>
			Promise.all([
				db
					.select({ id: collectionItems.collectionId, value: count() })
					.from(collectionItems)
					.where(inArray(collectionItems.collectionId, [...ids]))
					.groupBy(collectionItems.collectionId),
				db
					.select({ id: collectionFollows.collectionId, value: count() })
					.from(collectionFollows)
					.where(inArray(collectionFollows.collectionId, [...ids]))
					.groupBy(collectionFollows.collectionId),
			]),
		)
		const itemCount = new Map(items.map((row) => [row.id, row.value]))
		const followerCount = new Map(followers.map((row) => [row.id, row.value]))
		return new Map(
			ids.map((id) => [
				id,
				{ items: itemCount.get(id) ?? 0, followers: followerCount.get(id) ?? 0 },
			]),
		)
	}

	private async summariesOf(rows: readonly Row[]): Promise<CollectionSummary[]> {
		const counts = await this.countsOf(rows.map((row) => row.id))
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
		const [row] = await this.database.read((db) =>
			db.select().from(collections).where(eq(collections.id, id)),
		)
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
		const { rows, holding } = await this.database.read(async (db) => {
			const found = await db
				.select()
				.from(collections)
				.where(eq(collections.ownerId, ownerId))
				.orderBy(desc(collections.updatedAt))
			const held =
				threadId === null || !isEntityId(threadId) || found.length === 0
					? []
					: await db
							.select({ id: collectionItems.collectionId })
							.from(collectionItems)
							.where(
								and(
									eq(collectionItems.threadId, threadId),
									inArray(
										collectionItems.collectionId,
										found.map((row) => row.id),
									),
								),
							)
			return { rows: found, holding: new Set(held.map((row) => row.id)) }
		})
		const counts = await this.countsOf(rows.map((row) => row.id))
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
		const user = await this.core.getUser(userRef, principal)
		if (user.isErr()) return Result.err(user.error)
		const self = user.value.id === principal.userId
		const rows = await this.database.read((db) =>
			db
				.select()
				.from(collections)
				.where(
					self
						? eq(collections.ownerId, user.value.id)
						: and(eq(collections.ownerId, user.value.id), eq(collections.public, true)),
				)
				.orderBy(desc(collections.updatedAt)),
		)
		return Result.ok({ items: await this.summariesOf(rows) })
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
		const visibleCategories = (await this.core.listCategories(principal)).map((c) => c.id)
		const where = and(
			eq(collectionItems.collectionId, row.id),
			visibleCategories.length === 0
				? sql`false`
				: inArray(collectionItems.categoryId, visibleCategories),
		)
		const { total, ids, followed } = await this.database.read(async (db) => {
			const [counted] = await db.select({ value: count() }).from(collectionItems).where(where)
			const found = await db
				.select({ threadId: collectionItems.threadId })
				.from(collectionItems)
				.where(where)
				.orderBy(desc(collectionItems.addedAt), asc(collectionItems.threadId))
				.limit(COLLECTION_PAGE_SIZE)
				.offset((page - 1) * COLLECTION_PAGE_SIZE)
			const [follow] =
				principal.userId === null
					? []
					: await db
							.select({ id: collectionFollows.collectionId })
							.from(collectionFollows)
							.where(
								and(
									eq(collectionFollows.collectionId, row.id),
									eq(collectionFollows.userId, principal.userId),
								),
							)
			return {
				total: counted?.value ?? 0,
				ids: found.map((item) => item.threadId),
				followed: follow !== undefined,
			}
		})
		const [summary] = await this.summariesOf([row])
		const owner = await this.core.getUser(row.ownerId)
		const items = await this.core.getThreadSummaries(principal, ids)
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
		input: Static<typeof CreateInput>,
	): Promise<ForumResult<CollectionSummary>> {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!this.core.can(principal, 'collections.create')) {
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
		const [owned] = await this.database.read((db) =>
			db.select({ value: count() }).from(collections).where(eq(collections.ownerId, ownerId)),
		)
		if ((owned?.value ?? 0) >= COLLECTIONS_PER_USER) {
			return Result.err(failure('invalid', 'collections.limit', { max: COLLECTIONS_PER_USER }))
		}
		const [row] = await this.database.transaction((tx) =>
			tx
				.insert(collections)
				.values({
					ownerId,
					name: name.value,
					description: description.value,
					public: input.public ?? true,
				})
				.returning(),
		)
		if (row === undefined) return notFound()
		if (input.threadId !== undefined) {
			const saved = await this.save(principal, row.id, input.threadId, true)
			if (saved.isErr()) {
				await this.database.transaction((tx) =>
					tx.delete(collections).where(eq(collections.id, row.id)),
				)
				return Result.err(saved.error)
			}
		}
		const [summary] = await this.summariesOf([row])
		return Result.ok(summary)
	}

	async update(
		principal: Principal,
		input: Static<typeof UpdateInput>,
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
		const [updated] = await this.database.transaction((tx) =>
			tx
				.update(collections)
				.set({
					name: name.value,
					description: description.value,
					public: input.public ?? row.public,
					updatedAt: new Date(),
				})
				.where(eq(collections.id, row.id))
				.returning(),
		)
		const [summary] = await this.summariesOf([updated ?? row])
		return Result.ok(summary)
	}

	async remove(
		principal: Principal,
		id: string,
	): Promise<ForumResult<Readonly<{ id: string; deleted: boolean }>>> {
		const row = await this.owned(principal, id)
		if (row === null) return notFound()
		await this.database.transaction(async (tx) => {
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
		const itemsOf = async () => (await this.countsOf([row.id])).get(row.id)?.items ?? 0
		if (!on) {
			if (isEntityId(threadId)) {
				await this.database.transaction((tx) =>
					tx
						.delete(collectionItems)
						.where(
							and(eq(collectionItems.collectionId, row.id), eq(collectionItems.threadId, threadId)),
						),
				)
			}
			return Result.ok({ id: row.id, contains: false, items: await itemsOf() })
		}
		const thread = await this.core.locateThread(principal, threadId)
		if (thread.isErr()) return Result.err(thread.error)
		const categoryId = thread.value.resource.categoryId
		if (categoryId === undefined)
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'thread' }))
		if ((await itemsOf()) >= ITEMS_PER_COLLECTION) {
			return Result.err(failure('invalid', 'collections.full', { max: ITEMS_PER_COLLECTION }))
		}
		const added = await this.database.transaction(async (tx) => {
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
		if (added && row.public)
			await this.notifyFollowers(row, thread.value.threadId, thread.value.threadRef)
		return Result.ok({ id: row.id, contains: true, items: await itemsOf() })
	}

	async follow(
		principal: Principal,
		id: string,
		on: boolean,
	): Promise<ForumResult<Readonly<{ id: string; followed: boolean; followers: number }>>> {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const userId = principal.userId
		const row = await this.visible(principal, id)
		// Only a public collection can be followed; a private one may still be left.
		if (row === null || (on && !row.public)) return notFound()
		if (row.ownerId === userId) return Result.err(failure('invalid', 'collections.follow_own'))
		await this.database.transaction((tx) =>
			on
				? tx
						.insert(collectionFollows)
						.values({ collectionId: row.id, userId })
						.onConflictDoNothing()
				: tx
						.delete(collectionFollows)
						.where(
							and(eq(collectionFollows.collectionId, row.id), eq(collectionFollows.userId, userId)),
						),
		)
		const followers = (await this.countsOf([row.id])).get(row.id)?.followers ?? 0
		return Result.ok({ id: row.id, followed: on, followers })
	}

	/** Tells the followers of a public collection, who can see the thread, that it got one more. */
	private async notifyFollowers(row: Row, threadId: string, threadRef: string): Promise<void> {
		try {
			const followers = await this.database.read((db) =>
				db
					.select({ userId: collectionFollows.userId })
					.from(collectionFollows)
					.where(eq(collectionFollows.collectionId, row.id))
					.orderBy(desc(collectionFollows.createdAt))
					.limit(NOTIFY_MAX),
			)
			if (followers.length === 0) return
			const actor = await this.core.getUser(row.ownerId)
			if (actor.isErr()) return
			const detail = noticeDetail('notice.collection', {
				actor: actor.value.displayName,
				name: row.name,
			})
			await Promise.all(
				followers.map(async ({ userId }) => {
					const viewer = await this.core.principalOf(userId)
					if ((await this.core.locateThread(viewer, threadId)).isErr()) return
					await this.core.deliverNotification({
						// One notice per follower and thread, however often it is taken out and put back.
						id: collectionNoticeId(row.id, threadId, userId),
						recipientId: userId,
						kind: 'collection.updated',
						title: detail.title,
						titleKey: detail.key,
						titleParams: detail.params,
						path: `/collections/${row.id}`,
						threadId,
						actor: actor.value,
						createdAt: new Date().toISOString(),
					})
				}),
			)
			this.ctx.logger.debug('told collection followers', { collectionId: row.id, threadRef })
		} catch (error) {
			// The thread is saved; a notice that cannot go out is not worth failing it for.
			this.ctx.logger.error('could not tell collection followers', { error, collectionId: row.id })
		}
	}

	/** Keeps items in step with where their threads are, and drops deleted threads. */
	private async sync(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind === 'thread.updated' && event.categoryId !== event.previousCategoryId) {
			await this.database.transaction((tx) =>
				tx
					.update(collectionItems)
					.set({ categoryId: event.categoryId })
					.where(eq(collectionItems.threadId, event.threadId)),
			)
		} else if (event.kind === 'thread.deleted') {
			await this.database.transaction((tx) =>
				tx.delete(collectionItems).where(eq(collectionItems.threadId, event.threadId)),
			)
		}
	}
}

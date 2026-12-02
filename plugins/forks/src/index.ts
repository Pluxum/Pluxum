import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import {
	failure,
	hideSpoilersInSource,
	isEntityId,
	noticeDetail,
	type ForumNotification,
	type NoticeDetail,
	type Principal,
} from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumCorePlugin, type ForumResult, type PostAfterWriteEvent } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import { asc, count, desc, eq, inArray, or } from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import { forks, ForksDatabase } from './database'
import { ForksWorkbench, type ForksStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

export const FORKS_EXT_ID = 'forum-forks'
export const FORKS_POST_HOOK_ID = 'forum-forks.sync'

export type ForkLinkSummary = Readonly<{
	threadId: string
	threadRef: string
	title: string
	categorySlug: string
}>

export type PostForksExt = Readonly<{
	forkedTo: ForkLinkSummary[]
}>

export type ThreadForksExt = Readonly<{
	forkedFrom?: ForkLinkSummary & Readonly<{ postNumber: number }>
	forkedToCount: number
}>

const CreateInput = Type.Object({
	postId: Type.String({ maxLength: 64 }),
	categoryId: Type.String({ maxLength: 64 }),
	title: Type.String({ minLength: 1, maxLength: 200 }),
	body: Type.Optional(Type.String({ maxLength: 40_000 })),
	includeQuote: Type.Optional(Type.Boolean()),
})

const CreateOutput = Type.Object({
	threadId: Type.String(),
	threadRef: Type.String(),
	categorySlug: Type.String(),
})

function excerptOf(body: string, max = 220): string {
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

function forkNoticeId(forkId: string): string {
	const hex = createHash('sha256').update(`forked:${forkId}`).digest('hex')
	const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function noticeFields(
	detail: NoticeDetail,
): Pick<ForumNotification, 'title' | 'titleKey' | 'titleParams'> {
	return { title: detail.title, titleKey: detail.key, titleParams: detail.params }
}

/**
 * Topic forking from any floor (从某楼分叉出新主题).
 * Creates a new thread referencing the source floor, stores bidirectional links filtered by
 * category visibility, notifies the source post author, and exposes `listEdges()` for the graph.
 */
@Plugin({ displayName: 'Pluxum Forks', startTimeoutMs: 30_000 })
export class ForumForksPlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof ForksDatabase>
	/** Prevents recursive `entityExtension -> getThreadSummaries -> entityExtension` loops. */
	private readonly extGuard = new AsyncLocalStorage<boolean>()

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(ForksDatabase)
		this.ctx.effects.defer(
			this.core.registerUserRemoval({
				id: `${FORKS_EXT_ID}.removal`,
				remove: async ({ userId, ghostId }) => {
					await this.database.transaction((tx) =>
						tx.update(forks).set({ createdBy: ghostId }).where(eq(forks.createdBy, userId)),
					)
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: FORKS_EXT_ID,
				entity: 'post',
				load: (postIds, viewer) => this.postExt(postIds, viewer),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: FORKS_EXT_ID,
				entity: 'thread',
				load: (threadIds, viewer) => this.threadExt(threadIds, viewer),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: FORKS_EXT_ID,
				slots: ['post.actions', 'post.before', 'post.footer'],
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPostHook({
				id: FORKS_POST_HOOK_ID,
				afterWrite: (event) => this.sync(event),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: FORKS_EXT_ID,
				action: 'create',
				method: 'POST',
				login: true,
				input: CreateInput,
				output: CreateOutput,
				handle: ({ principal, input }) => this.createFork(principal, input),
			}),
		)
		this.ctx.service(WorkbenchRef)?.publish(ForksWorkbench, {
			forks: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<ForksStatus> {
		const [row] = await this.database.read((db) => db.select({ value: count() }).from(forks))
		return { total: row?.value ?? 0 }
	}

	/** Edges for the thread relation graph plugin (C12). */
	async listEdges(
		options: Readonly<{ threadIds?: readonly string[]; limit?: number }> = {},
	): Promise<Array<Readonly<{ sourceThreadId: string; targetThreadId: string; count: number }>>> {
		const ids = options.threadIds?.filter(isEntityId)
		if (ids !== undefined && ids.length === 0) return []
		const limit = Math.min(Math.max(1, options.limit ?? 200), 500)
		const rows = await this.database.read((db) =>
			db
				.select({
					sourceThreadId: forks.sourceThreadId,
					targetThreadId: forks.targetThreadId,
				})
				.from(forks)
				.where(
					ids === undefined
						? undefined
						: or(inArray(forks.sourceThreadId, ids), inArray(forks.targetThreadId, ids)),
				)
				.orderBy(desc(forks.createdAt))
				.limit(limit),
		)
		return rows.map((row) => ({ ...row, count: 1 }))
	}

	async postExt(postIds: readonly string[], viewer: Principal): Promise<Map<string, PostForksExt>> {
		if (this.extGuard.getStore()) return new Map()
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.database.read((db) =>
			db.select().from(forks).where(inArray(forks.sourcePostId, ids)).orderBy(asc(forks.createdAt)),
		)
		if (rows.length === 0) return new Map()
		const visibleTargets = await this.extGuard.run(true, () =>
			this.core.getThreadSummaries(
				viewer,
				rows.map((r) => r.targetThreadId),
			),
		)
		const targetMap = new Map(visibleTargets.map((t) => [t.id, t]))
		const out = new Map<string, PostForksExt>()
		for (const row of rows) {
			const target = targetMap.get(row.targetThreadId)
			if (!target) continue
			let entry = out.get(row.sourcePostId)
			if (!entry) {
				entry = { forkedTo: [] }
				out.set(row.sourcePostId, entry)
			}
			entry.forkedTo.push({
				threadId: target.id,
				threadRef: target.ref,
				title: target.title,
				categorySlug: target.category.slug,
			})
		}
		return out
	}

	async threadExt(
		threadIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, ThreadForksExt>> {
		if (this.extGuard.getStore()) return new Map()
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const [fromRows, toRows] = await this.database.read((db) =>
			Promise.all([
				db.select().from(forks).where(inArray(forks.targetThreadId, ids)),
				db.select().from(forks).where(inArray(forks.sourceThreadId, ids)),
			]),
		)
		if (fromRows.length === 0 && toRows.length === 0) return new Map()
		const candidateIds = [
			...fromRows.map((r) => r.sourceThreadId),
			...toRows.map((r) => r.targetThreadId),
		]
		const visible = await this.extGuard.run(true, () =>
			this.core.getThreadSummaries(viewer, candidateIds),
		)
		const byId = new Map(visible.map((t) => [t.id, t]))

		const out = new Map<string, ThreadForksExt>()
		for (const row of fromRows) {
			const source = byId.get(row.sourceThreadId)
			if (!source) continue
			out.set(row.targetThreadId, {
				forkedFrom: {
					threadId: source.id,
					threadRef: source.ref,
					title: source.title,
					categorySlug: source.category.slug,
					postNumber: row.sourcePostNumber,
				},
				forkedToCount: 0,
			})
		}
		for (const row of toRows) {
			if (!byId.has(row.targetThreadId)) continue
			const current = out.get(row.sourceThreadId)
			if (current) {
				out.set(row.sourceThreadId, { ...current, forkedToCount: current.forkedToCount + 1 })
			} else {
				out.set(row.sourceThreadId, { forkedToCount: 1 })
			}
		}
		return out
	}

	async createFork(
		principal: Principal,
		input: Static<typeof CreateInput>,
	): Promise<ForumResult<Static<typeof CreateOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.core.locatePost(principal, input.postId)
		if (located.isErr()) return Result.err(located.error)
		const source = located.value

		const categories = await this.core.listCategories(principal)
		const targetCat = categories.find((c) => c.id === input.categoryId && c.kind === 'board')
		if (!targetCat)
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'category' }))
		if (!targetCat.can.createThread) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}

		const sourcePath =
			source.postNumber === 1
				? `/t/${source.threadRef}`
				: `/t/${source.threadRef}/${source.postNumber}`
		const sourceTitle = source.threadTitle || '动态'
		const parts: string[] = [`分叉自 [${sourceTitle} #${source.postNumber}](${sourcePath})`]
		if (input.includeQuote !== false) {
			const snippet = excerptOf(source.body)
			if (snippet !== '') parts.push(`> ${snippet}`)
		}
		const userBody = input.body?.trim() ?? ''
		if (userBody !== '') parts.push(userBody)

		const created = await this.core.createThread(principal, {
			categoryId: targetCat.id,
			title: input.title,
			body: parts.join('\n\n'),
		})
		if (created.isErr()) return Result.err(created.error)

		const [row] = await this.database.transaction((tx) =>
			tx
				.insert(forks)
				.values({
					sourceThreadId: source.threadId,
					sourcePostId: source.postId,
					sourcePostNumber: source.postNumber,
					sourceCategoryId: source.resource.categoryId ?? source.threadId,
					targetThreadId: created.value.id,
					targetCategoryId: targetCat.id,
					createdBy: userId,
				})
				.returning(),
		)
		if (!row) throw new Error('Fork insert returned no row')

		if (source.authorId !== userId) {
			await this.notifyForked(row.id, source.authorId, userId, created.value, targetCat.slug)
		}

		return Result.ok({
			threadId: created.value.id,
			threadRef: created.value.ref,
			categorySlug: targetCat.slug,
		})
	}

	private async notifyForked(
		forkId: string,
		recipientId: string,
		actorId: string,
		target: Readonly<{ id: string; ref: string; title: string }>,
		categorySlug: string,
	): Promise<void> {
		try {
			const viewer = await this.core.principalOf(recipientId)
			if ((await this.core.locateThread(viewer, target.id)).isErr()) return
			const actor = await this.core.getUser(actorId)
			if (actor.isErr()) return
			await this.core.deliverNotification({
				id: forkNoticeId(forkId),
				recipientId,
				kind: 'post.forked',
				...noticeFields(
					noticeDetail('notice.forked', {
						actor: actor.value.displayName,
						title: target.title,
					}),
				),
				path: `/c/${categorySlug}/t/${target.ref}`,
				threadId: target.id,
				actor: actor.value,
				createdAt: new Date().toISOString(),
			})
		} catch (error) {
			this.ctx.logger.error('could not send fork notice', { error, forkId })
		}
	}

	private async sync(event: PostAfterWriteEvent): Promise<void> {
		switch (event.kind) {
			case 'post.deleted':
				await this.database.transaction((tx) =>
					tx.delete(forks).where(eq(forks.sourcePostId, event.postId)),
				)
				return
			case 'thread.deleted':
				await this.database.transaction((tx) =>
					tx
						.delete(forks)
						.where(
							or(
								eq(forks.sourceThreadId, event.threadId),
								eq(forks.targetThreadId, event.threadId),
							),
						),
				)
				return
			case 'thread.updated':
				if (event.categoryId !== event.previousCategoryId) {
					await this.database.transaction(async (tx) => {
						await tx
							.update(forks)
							.set({ sourceCategoryId: event.categoryId })
							.where(eq(forks.sourceThreadId, event.threadId))
						await tx
							.update(forks)
							.set({ targetCategoryId: event.categoryId })
							.where(eq(forks.targetThreadId, event.threadId))
					})
				}
				return
			default:
		}
	}
}

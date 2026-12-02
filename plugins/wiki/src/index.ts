import {
	failure,
	isEntityId,
	isSignedIn,
	type PermissionNodeDef,
	type Principal,
} from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumCorePlugin, type ForumResult, type PostAfterWriteEvent } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import { count, eq, inArray } from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import { WikiDatabase, wikiPosts } from './database'
import { WikiWorkbench, type WikiStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

export const WIKI_EXT_ID = 'forum-wiki'
export const WIKI_POLICY_ID = 'forum-wiki.edit'
export const WIKI_POST_HOOK_ID = 'forum-wiki.sync'

export const WIKI_PERMISSION_NODES: readonly PermissionNodeDef[] = Object.freeze([
	{
		node: 'wiki.edit',
		label: '编辑 Wiki 楼',
		description: '在未锁定的 Wiki 主题中协作编辑主楼',
		default: 'member',
		contextual: true,
	},
	{
		node: 'wiki.manage',
		label: '管理 Wiki 楼',
		description: '将他人的主题主楼设为或取消 Wiki 协作模式',
		default: 'moderator',
		contextual: true,
	},
])

export type PostWikiExt = Readonly<{ wiki: true; enabledAt: string }>
export type ThreadWikiExt = Readonly<{ wiki: true }>

const ToggleInput = Type.Object({
	postId: Type.String({ maxLength: 64 }),
	enabled: Type.Boolean(),
})

const ToggleOutput = Type.Object({
	postId: Type.String(),
	threadId: Type.String(),
	wiki: Type.Boolean(),
})

/**
 * Collaborative Wiki opening posts (Wiki 楼).
 * Grants `post.edit` on marked opening posts (when unlocked) via a core permission policy,
 * letting members collaborate while preserving full edit revisions.
 */
@Plugin({ displayName: 'Pluxum Wiki', startTimeoutMs: 30_000 })
export class ForumWikiPlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof WikiDatabase>
	private readonly wikiPostIds = new Set<string>()

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(WikiDatabase)
		const existing = await this.database.read((db) =>
			db.select({ postId: wikiPosts.postId }).from(wikiPosts),
		)
		for (const row of existing) this.wikiPostIds.add(row.postId)

		this.ctx.effects.defer(
			this.core.registerPermissions({
				id: WIKI_EXT_ID,
				label: 'Wiki 楼',
				nodes: WIKI_PERMISSION_NODES,
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPermissionPolicy({
				id: WIKI_POLICY_ID,
				evaluate: ({ principal, action, resource, has }) => {
					if (action !== 'post.edit' || !isSignedIn(principal)) return 'abstain'
					if (resource.postId === undefined || !this.wikiPostIds.has(resource.postId)) {
						return 'abstain'
					}
					if (resource.locked) return 'abstain'
					if (!has('category.view') || !has('wiki.edit')) return 'abstain'
					return 'allow'
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUserRemoval({
				id: `${WIKI_EXT_ID}.removal`,
				remove: async ({ userId, ghostId }) => {
					await this.database.transaction((tx) =>
						tx.update(wikiPosts).set({ enabledBy: ghostId }).where(eq(wikiPosts.enabledBy, userId)),
					)
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: WIKI_EXT_ID,
				entity: 'post',
				load: (postIds) => this.postExt(postIds),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: WIKI_EXT_ID,
				entity: 'thread',
				load: (threadIds) => this.threadExt(threadIds),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: WIKI_EXT_ID,
				slots: ['post.actions', 'thread.badges', 'post.footer'],
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPostHook({
				id: WIKI_POST_HOOK_ID,
				afterWrite: (event) => this.sync(event),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: WIKI_EXT_ID,
				action: 'toggle',
				method: 'POST',
				login: true,
				input: ToggleInput,
				output: ToggleOutput,
				handle: ({ principal, input }) => this.toggle(principal, input.postId, input.enabled),
			}),
		)
		this.ctx.effects.defer(() => this.wikiPostIds.clear())
		this.ctx.service(WorkbenchRef)?.publish(WikiWorkbench, {
			wiki: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<WikiStatus> {
		const [row] = await this.database.read((db) => db.select({ value: count() }).from(wikiPosts))
		return { wikiThreads: row?.value ?? 0 }
	}

	async postExt(postIds: readonly string[]): Promise<Map<string, PostWikiExt>> {
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.database.read((db) =>
			db.select().from(wikiPosts).where(inArray(wikiPosts.postId, ids)),
		)
		return new Map(
			rows.map((row) => [row.postId, { wiki: true, enabledAt: row.enabledAt.toISOString() }]),
		)
	}

	async threadExt(threadIds: readonly string[]): Promise<Map<string, ThreadWikiExt>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.database.read((db) =>
			db
				.select({ threadId: wikiPosts.threadId })
				.from(wikiPosts)
				.where(inArray(wikiPosts.threadId, ids)),
		)
		return new Map(rows.map((row) => [row.threadId, { wiki: true }]))
	}

	async toggle(
		principal: Principal,
		postId: string,
		enabled: boolean,
	): Promise<ForumResult<Static<typeof ToggleOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.core.locatePost(principal, postId)
		if (located.isErr()) return Result.err(located.error)
		const post = located.value
		if (post.postNumber !== 1) {
			return Result.err(failure('invalid', 'wiki.opening_only'))
		}
		const canManage =
			post.threadAuthorId === userId || this.core.can(principal, 'wiki.manage', post.resource)
		if (!canManage) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		if (enabled) {
			await this.database.transaction((tx) =>
				tx
					.insert(wikiPosts)
					.values({
						postId: post.postId,
						threadId: post.threadId,
						enabledBy: userId,
					})
					.onConflictDoNothing(),
			)
			this.wikiPostIds.add(post.postId)
		} else {
			await this.database.transaction((tx) =>
				tx.delete(wikiPosts).where(eq(wikiPosts.postId, post.postId)),
			)
			this.wikiPostIds.delete(post.postId)
		}
		return Result.ok({ postId: post.postId, threadId: post.threadId, wiki: enabled })
	}

	private async sync(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind !== 'thread.deleted') return
		const deleted = await this.database.transaction((tx) =>
			tx
				.delete(wikiPosts)
				.where(eq(wikiPosts.threadId, event.threadId))
				.returning({ postId: wikiPosts.postId }),
		)
		for (const row of deleted) this.wikiPostIds.delete(row.postId)
	}
}

import type { ForumResult, PostAfterWriteEvent } from '@pluxum/core'
import {
	failure,
	isEntityId,
	isSignedIn,
	type PermissionNodeDef,
	type Principal,
} from '@pluxum/domain'
import { Result } from 'better-result'
import { eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { wikiPosts } from '../database.ts'
import { Feature } from './feature.ts'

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

const ToggleInput = z.object({
	postId: z.string().max(64),
	enabled: z.boolean(),
})

const ToggleOutput = z.object({
	postId: z.string(),
	threadId: z.string(),
	wiki: z.boolean(),
})

/**
 * Collaborative Wiki opening posts (Wiki 楼).
 * Grants `post.edit` on marked opening posts (when unlocked) via a core permission policy,
 * letting members collaborate while preserving full edit revisions.
 */
export class WikiFeature extends Feature {
	private readonly wikiPostIds = new Set<string>()

	override async start(): Promise<void> {
		const existing = await this.db.select({ postId: wikiPosts.postId }).from(wikiPosts)
		for (const row of existing) this.wikiPostIds.add(row.postId)

		this.forum.registerPermissions({
			id: WIKI_EXT_ID,
			label: 'Wiki 楼',
			nodes: WIKI_PERMISSION_NODES,
		})
		this.forum.registerPermissionPolicy({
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
		})
		this.forum.registerUserRemoval({
			id: `${WIKI_EXT_ID}.removal`,
			remove: async ({ userId, ghostId }) => {
				await this.db
					.update(wikiPosts)
					.set({ enabledBy: ghostId })
					.where(eq(wikiPosts.enabledBy, userId))
			},
		})
		this.forum.registerEntityExtension({
			id: WIKI_EXT_ID,
			entity: 'post',
			load: (postIds) => this.postExt(postIds),
		})
		this.forum.registerEntityExtension({
			id: WIKI_EXT_ID,
			entity: 'thread',
			load: (threadIds) => this.threadExt(threadIds),
		})
		this.forum.registerUiSlots({
			id: WIKI_EXT_ID,
			slots: ['post.actions', 'thread.badges', 'post.footer'],
		})
		this.forum.registerPostHook({
			id: WIKI_POST_HOOK_ID,
			afterWrite: (event) => this.sync(event),
		})
		this.api.registerExtAction({
			extId: WIKI_EXT_ID,
			action: 'toggle',
			method: 'POST',
			login: true,
			input: ToggleInput,
			output: ToggleOutput,
			handle: ({ principal, input }) => this.toggle(principal, input.postId, input.enabled),
		})
		this.onDispose(() => {
			this.wikiPostIds.clear()
		})
	}

	private async postExt(postIds: readonly string[]): Promise<Map<string, PostWikiExt>> {
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.db.select().from(wikiPosts).where(inArray(wikiPosts.postId, ids))
		return new Map(
			rows.map((row) => [row.postId, { wiki: true, enabledAt: row.enabledAt.toISOString() }]),
		)
	}

	private async threadExt(threadIds: readonly string[]): Promise<Map<string, ThreadWikiExt>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.db
			.select({ threadId: wikiPosts.threadId })
			.from(wikiPosts)
			.where(inArray(wikiPosts.threadId, ids))
		return new Map(rows.map((row) => [row.threadId, { wiki: true }]))
	}

	private async toggle(
		principal: Principal,
		postId: string,
		enabled: boolean,
	): Promise<ForumResult<z.infer<typeof ToggleOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locatePost(principal, postId)
		if (located.isErr()) return Result.err(located.error)
		const post = located.value
		if (post.postNumber !== 1) {
			return Result.err(failure('invalid', 'wiki.opening_only'))
		}
		const canManage =
			post.threadAuthorId === userId || this.forum.can(principal, 'wiki.manage', post.resource)
		if (!canManage) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		if (enabled) {
			await this.db
				.insert(wikiPosts)
				.values({
					postId: post.postId,
					threadId: post.threadId,
					enabledBy: userId,
				})
				.onConflictDoNothing()
			this.wikiPostIds.add(post.postId)
		} else {
			await this.db.delete(wikiPosts).where(eq(wikiPosts.postId, post.postId))
			this.wikiPostIds.delete(post.postId)
		}
		return Result.ok({ postId: post.postId, threadId: post.threadId, wiki: enabled })
	}

	private async sync(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind !== 'thread.deleted') return
		const deleted = await this.db
			.delete(wikiPosts)
			.where(eq(wikiPosts.threadId, event.threadId))
			.returning({ postId: wikiPosts.postId })
		for (const row of deleted) this.wikiPostIds.delete(row.postId)
	}
}

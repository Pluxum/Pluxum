import { createHash } from 'node:crypto'
import type { ForumResult, PostAfterWriteEvent } from '@pluxum/core'
import {
	failure,
	isEntityId,
	type PermissionNodeDef,
	type PostDto,
	type Principal,
	type ThreadDto,
	type UserDto,
} from '@pluxum/domain'
import { Result } from 'better-result'
import { asc, eq, inArray, max } from 'drizzle-orm'
import { z } from 'zod'
import { anonymousAliases, anonymousThreads } from '../database.ts'
import { Feature } from './feature.ts'

export const ANONYMOUS_EXT_ID = 'forum-anonymous'
export const ANONYMOUS_TRANSFORM_ID = 'forum-anonymous.mask'
export const ANONYMOUS_HOOK_ID = 'forum-anonymous.sync'

export const ANONYMOUS_PERMISSION_NODES: readonly PermissionNodeDef[] = Object.freeze([
	{
		node: 'anonymous.reveal',
		label: '查看匿名真身',
		description: '审计匿名树洞帖中的匿名马甲与真实成员对应关系',
		default: 'moderator',
		contextual: true,
	},
])

export const ForumAnonymousConfig = z.object({
	categories: z.string().default('').meta({
		title: '默认匿名版块 Slug',
		description: '多个版块 Slug 用英文逗号分隔，这些版块下的全部帖子自动启用树洞匿名',
	}),
	allowOptIn: z
		.boolean()
		.default(true)
		.meta({
			title: '允许成员发布普通主题时设为匿名树洞',
			'x-ui': { widget: 'switch' },
		}),
})
export type ForumAnonymousConfig = z.infer<typeof ForumAnonymousConfig>

const EnableInput = z.object({ threadId: z.string().max(64) })
const EnableOutput = z.object({ threadId: z.string(), anonymous: z.boolean() })

const RevealInput = z.object({ threadId: z.string().max(64) })
const RevealAliasDto = z.object({
	aliasNumber: z.number().int(),
	codename: z.string(),
	userId: z.string(),
	handle: z.string(),
	displayName: z.string(),
})
const RevealOutput = z.object({
	threadId: z.string(),
	aliases: z.array(RevealAliasDto),
})

function syntheticAnonId(threadId: string, aliasNumber: number): string {
	const hex = createHash('sha256').update(`anon:${threadId}:${aliasNumber}`).digest('hex')
	const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function parseCategorySlugs(csv: string): Set<string> {
	return new Set(
		csv
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean),
	)
}

/**
 * Treehole per-thread consistent anonymous aliases (树洞马甲).
 * Masks author identities cleanly across `ThreadDto` and `PostDto` while keeping server-side
 * edit/delete ownership intact and letting authorized moderators audit aliases via `reveal`.
 */
export class AnonymousFeature extends Feature {
	private get config(): ForumAnonymousConfig {
		return this.host.config.anonymous
	}
	private configuredSlugs = new Set<string>()

	override async start(): Promise<void> {
		this.configuredSlugs = parseCategorySlugs(this.config.categories)

		const existing = await this.db
			.select({ threadId: anonymousThreads.threadId })
			.from(anonymousThreads)
		await this.forum.protectThreads(
			existing.map((row) => row.threadId),
			[...this.configuredSlugs],
		)

		this.forum.registerPermissions({
			id: ANONYMOUS_EXT_ID,
			label: '匿名树洞',
			nodes: ANONYMOUS_PERMISSION_NODES,
		})
		this.forum.registerDtoTransform({
			id: ANONYMOUS_TRANSFORM_ID,
			required: true,
			transformThreads: (threads) => this.maskThreads(threads),
			transformPosts: (posts) => this.maskPosts(posts),
		})
		this.forum.registerEntityExtension({
			id: ANONYMOUS_EXT_ID,
			entity: 'thread',
			load: (threadIds) => this.threadExt(threadIds),
		})
		this.forum.registerUiSlots({
			id: ANONYMOUS_EXT_ID,
			slots: ['composer.toolbar', 'thread.badges', 'post.footer'],
		})
		this.forum.registerPostHook({
			id: ANONYMOUS_HOOK_ID,
			afterWrite: (event) => this.onPostEvent(event),
		})
		this.forum.registerUserRemoval({
			id: `${ANONYMOUS_EXT_ID}.removal`,
			remove: async ({ userId }) => {
				await this.db.delete(anonymousAliases).where(eq(anonymousAliases.userId, userId))
			},
		})
		this.api.registerExtAction({
			extId: ANONYMOUS_EXT_ID,
			action: 'enable',
			method: 'POST',
			login: true,
			input: EnableInput,
			output: EnableOutput,
			handle: ({ principal, input }) => this.enableThread(principal, input.threadId),
		})
		this.api.registerExtAction({
			extId: ANONYMOUS_EXT_ID,
			action: 'reveal',
			method: 'GET',
			login: true,
			input: RevealInput,
			output: RevealOutput,
			handle: ({ principal, input }) => this.revealThread(principal, input.threadId),
		})
		this.forum.registerAnonymityPolicy({
			allowsOptIn: () => this.config.allowOptIn,
			category: (slug) => this.configuredSlugs.has(slug),
		})
	}

	private async resolveAnonymousThreadIds(threadIds: readonly string[]): Promise<Set<string>> {
		return this.forum.anonymousThreadIds(threadIds.filter(isEntityId))
	}

	private async threadExt(
		threadIds: readonly string[],
	): Promise<Map<string, Readonly<{ anonymous: true }>>> {
		const anon = await this.resolveAnonymousThreadIds(threadIds)
		return new Map([...anon].map((id) => [id, { anonymous: true }]))
	}

	private async enableThread(
		principal: Principal,
		threadRef: string,
	): Promise<ForumResult<z.infer<typeof EnableOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!this.config.allowOptIn) {
			return Result.err(failure('forbidden', 'anonymous.disabled'))
		}
		const located = await this.forum.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		const openingId = await this.forum.openingPostIdOf(located.value.threadId)
		const snap = openingId ? await this.forum.postSnapshot(openingId) : null
		const isAuthor = snap?.authorId === userId
		const canModerate = this.forum.can(principal, 'post.delete', located.value.resource)
		if (!isAuthor && !canModerate) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}

		await this.db
			.insert(anonymousThreads)
			.values({ threadId: located.value.threadId })
			.onConflictDoNothing()
		await this.forum.protectThreads([located.value.threadId])
		if (snap) {
			await this.ensureAliases(
				new Map([[located.value.threadId, new Set([snap.authorId])]]),
				new Map([[located.value.threadId, snap.authorId]]),
			)
		}
		return Result.ok({ threadId: located.value.threadId, anonymous: true })
	}

	private async revealThread(
		principal: Principal,
		threadRef: string,
	): Promise<ForumResult<z.infer<typeof RevealOutput>>> {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		if (!this.forum.can(principal, 'anonymous.reveal', located.value.resource)) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		const rows = await this.db
			.select()
			.from(anonymousAliases)
			.where(eq(anonymousAliases.threadId, located.value.threadId))
			.orderBy(asc(anonymousAliases.aliasNumber))
		const users = await Promise.all(rows.map((r) => this.forum.getUser(r.userId)))
		// Every reveal leaves a trace of who looked.
		this.log.warn('anonymous identities revealed', {
			actorId: principal.userId,
			threadId: located.value.threadId,
			aliases: rows.length,
		})
		return Result.ok({
			threadId: located.value.threadId,
			aliases: rows.map((r, i) => {
				const u = users[i]
				return {
					aliasNumber: r.aliasNumber,
					codename: r.codename,
					userId: r.userId,
					handle: u && u.isOk() ? u.value.handle : 'unknown',
					displayName: u && u.isOk() ? u.value.displayName : '已注销成员',
				}
			}),
		})
	}

	private async ensureAliases(
		neededByThread: Map<string, Set<string>>,
		opByThread: Map<string, string>,
	): Promise<Map<string, Map<string, { aliasNumber: number; codename: string }>>> {
		const threadIds = [...neededByThread.keys()].filter(isEntityId).toSorted()
		if (threadIds.length === 0) return new Map()

		return this.db.transaction(async (tx) => {
			await tx
				.insert(anonymousThreads)
				.values(threadIds.map((threadId) => ({ threadId })))
				.onConflictDoNothing()
			await tx
				.select({ id: anonymousThreads.threadId })
				.from(anonymousThreads)
				.where(inArray(anonymousThreads.threadId, threadIds))
				.orderBy(asc(anonymousThreads.threadId))
				.for('update')
			const existing = await tx
				.select()
				.from(anonymousAliases)
				.where(inArray(anonymousAliases.threadId, threadIds))
			const maxRows = await tx
				.select({ threadId: anonymousAliases.threadId, value: max(anonymousAliases.aliasNumber) })
				.from(anonymousAliases)
				.where(inArray(anonymousAliases.threadId, threadIds))
				.groupBy(anonymousAliases.threadId)

			const out = new Map<string, Map<string, { aliasNumber: number; codename: string }>>()
			for (const row of existing) {
				let byUser = out.get(row.threadId)
				if (!byUser) {
					byUser = new Map()
					out.set(row.threadId, byUser)
				}
				byUser.set(row.userId, { aliasNumber: row.aliasNumber, codename: row.codename })
			}

			const nextNumByThread = new Map(maxRows.map((r) => [r.threadId, (r.value ?? 0) + 1]))
			const toInsert: Array<typeof anonymousAliases.$inferInsert> = []

			for (const [threadId, usersNeeded] of neededByThread) {
				let byUser = out.get(threadId)
				if (!byUser) {
					byUser = new Map()
					out.set(threadId, byUser)
				}
				const opId = opByThread.get(threadId)
				const ordered = [...usersNeeded].toSorted((a, b) =>
					a === opId ? -1 : b === opId ? 1 : a.localeCompare(b),
				)
				for (const userId of ordered) {
					if (!isEntityId(userId) || byUser.has(userId)) continue
					const num = nextNumByThread.get(threadId) ?? 1
					nextNumByThread.set(threadId, num + 1)
					const codename = userId === opId ? '匿名楼主' : `匿名 #${num}`
					byUser.set(userId, { aliasNumber: num, codename })
					toInsert.push({ threadId, userId, aliasNumber: num, codename })
				}
			}

			if (toInsert.length > 0) {
				await tx.insert(anonymousAliases).values(toInsert).onConflictDoNothing()
			}
			return out
		})
	}

	private maskUser(
		threadId: string,
		aliasMap: Map<string, Map<string, { aliasNumber: number; codename: string }>>,
		user: UserDto,
	): UserDto {
		if (user.ext?.[ANONYMOUS_EXT_ID]) return user
		const entry = aliasMap.get(threadId)?.get(user.id)
		if (!entry) throw new Error('Anonymous alias unavailable')
		return {
			id: syntheticAnonId(threadId, entry.aliasNumber),
			handle: `anon-${entry.aliasNumber}`,
			displayName: entry.codename,
			ext: { [ANONYMOUS_EXT_ID]: { anonymous: true, aliasNumber: entry.aliasNumber } },
		}
	}

	private async maskThreads<T extends ThreadDto>(threads: readonly T[]): Promise<T[]> {
		const anonSet = await this.resolveAnonymousThreadIds(threads.map((t) => t.id))
		if (anonSet.size === 0) return [...threads]
		const needed = new Map<string, Set<string>>()
		const opByThread = new Map<string, string>()
		for (const t of threads) {
			if (!anonSet.has(t.id)) continue
			opByThread.set(t.id, t.author.id)
			const set = needed.get(t.id) ?? new Set<string>()
			set.add(t.author.id)
			for (const nested of [t.opening, t.latestReply]) {
				if (!nested) continue
				for (const user of [nested.author, nested.replyTo]) {
					if (user && !user.ext?.[ANONYMOUS_EXT_ID]) set.add(user.id)
				}
			}
			needed.set(t.id, set)
		}
		const aliasMap = await this.ensureAliases(needed, opByThread)
		const maskPost = (p: PostDto): PostDto => ({
			...p,
			author: this.maskUser(p.threadId, aliasMap, p.author),
			replyTo: p.replyTo ? this.maskUser(p.threadId, aliasMap, p.replyTo) : null,
		})
		return threads.map((t) => {
			if (!anonSet.has(t.id)) return t
			return Object.assign(
				{ ...t },
				{
					author: this.maskUser(t.id, aliasMap, t.author),
					...(t.opening ? { opening: maskPost(t.opening) } : {}),
					...(t.latestReply ? { latestReply: maskPost(t.latestReply) } : {}),
				},
			)
		})
	}

	private async maskPosts<T extends PostDto>(posts: readonly T[]): Promise<T[]> {
		const anonSet = await this.resolveAnonymousThreadIds(posts.map((p) => p.threadId))
		if (anonSet.size === 0) return [...posts]
		const needed = new Map<string, Set<string>>()
		const opByThread = new Map<string, string>()
		await Promise.all(
			[...anonSet].map(async (tid) => {
				const openId = await this.forum.openingPostIdOf(tid)
				const snap = openId ? await this.forum.postSnapshot(openId) : null
				if (snap) opByThread.set(tid, snap.authorId)
			}),
		)
		for (const p of posts) {
			if (!anonSet.has(p.threadId)) continue
			const set = needed.get(p.threadId) ?? new Set<string>()
			set.add(p.author.id)
			if (p.replyTo) set.add(p.replyTo.id)
			needed.set(p.threadId, set)
		}
		const aliasMap = await this.ensureAliases(needed, opByThread)
		return posts.map((p) => {
			if (!anonSet.has(p.threadId)) return p
			return Object.assign(
				{ ...p },
				{
					author: this.maskUser(p.threadId, aliasMap, p.author),
					replyTo: p.replyTo ? this.maskUser(p.threadId, aliasMap, p.replyTo) : null,
				},
			)
		})
	}

	private async onPostEvent(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind !== 'thread.deleted') return
		await this.db.transaction(async (tx) => {
			await tx.delete(anonymousThreads).where(eq(anonymousThreads.threadId, event.threadId))
			await tx.delete(anonymousAliases).where(eq(anonymousAliases.threadId, event.threadId))
		})
	}
}

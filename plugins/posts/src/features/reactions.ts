import { Feature } from './feature.ts'
import { failure, isEntityId } from '@pluxum/domain'
import type { Principal } from '@pluxum/domain'
import { type ForumResult } from '@pluxum/core'
import { Result } from 'better-result'
import { and, count, desc, eq, gte, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { ForumPostsConfig } from '../config.ts'
import { reactions } from '../database.ts'

/** The extension's ID: the key of its data in a post's `ext` and its segment of the ext ingress. */
export const REACTIONS_EXT_ID = 'forum-reactions'

/** The reactions there are: a like, and 「有用」 for a reply that helped. */
export const REACTION_KINDS = ['like', 'useful'] as const
export type ReactionKind = (typeof REACTION_KINDS)[number]

const Tally = z.object({
	/** How many people gave this reaction. */
	count: z.number().int().min(0),
	/** Whether the viewer is one of them. */
	reacted: z.boolean(),
})
type Tally = z.infer<typeof Tally>

/**
 * What a post's `ext['forum-reactions']` holds, and what the `react` action answers: the likes at
 * the top level (the shape from before there was a second reaction), 「有用」 under `useful`.
 */
export const ReactionSummary = z.object({
	count: z.number().int().min(0),
	reacted: z.boolean(),
	useful: Tally,
})
export type ReactionSummary = z.infer<typeof ReactionSummary>

const ReactInput = z.object({
	postId: z.string().max(64),
	/** Which reaction; a like when left out. */
	kind: z.enum(REACTION_KINDS).optional(),
	/** The state to end in, not a toggle: repeating the call changes nothing. */
	on: z.boolean(),
})

/** What a thread's `ext['forum-reactions']` holds: whether its posts offer 「有用」. */
export const ThreadReactions = z.object({ useful: z.boolean() })
export type ThreadReactions = z.infer<typeof ThreadReactions>

const none = (): ReactionSummary => ({
	count: 0,
	reacted: false,
	useful: { count: 0, reacted: false },
})

/**
 * Likes and 「有用」 on posts, as an extension of the forum: it keeps its own table, attaches a
 * summary to every post DTO, fills the `post.reactions` slot of the frontend and serves one action
 * behind the ext ingress. Both count towards the thread's place in 「热门」, each with its own
 * weight (config). Stopping it removes all of that; the reactions stay stored and return with it.
 */
export type ReactionChangeEvent = Readonly<{
	postId: string
	threadId: string
	postAuthorId: string
	actorId: string
	kind: ReactionKind
	on: boolean
}>

export class ReactionsFeature extends Feature {
	private get config(): ForumPostsConfig['reactions'] {
		return this.host.config.reactions
	}
	private readonly listeners = new Set<(event: ReactionChangeEvent) => void | Promise<void>>()

	/** Subscribes to post reaction toggles (used by trust and bounty plugins). */
	registerReactionListener(
		listener: (event: ReactionChangeEvent) => void | Promise<void>,
	): () => void {
		this.listeners.add(listener)
		return () => {
			this.listeners.delete(listener)
		}
	}

	/** Reaction counts received on posts authored by `userId` (optionally since an ISO instant). */
	async receivedCounts(
		userId: string,
		sinceIso?: string,
	): Promise<Readonly<{ likes: number; useful: number }>> {
		if (!isEntityId(userId)) return { likes: 0, useful: 0 }
		const since = sinceIso ? new Date(sinceIso) : null
		const validSince = since !== null && !Number.isNaN(since.getTime()) ? since : null
		const postIds = await this.forum.postIdsByAuthor(userId)
		if (postIds.length === 0) return { likes: 0, useful: 0 }
		const rows = await this.db
			.select({ kind: reactions.kind, value: count() })
			.from(reactions)
			.where(
				and(
					inArray(reactions.postId, postIds),
					sql`${reactions.userId} <> ${userId}`,
					validSince === null ? undefined : gte(reactions.createdAt, validSince),
				),
			)
			.groupBy(reactions.kind)
		let likes = 0
		let useful = 0
		for (const row of rows) {
			if (row.kind === 'like') likes = row.value
			else if (row.kind === 'useful') useful = row.value
		}
		return { likes, useful }
	}

	/** Top reacted posts in a thread (used by live stream recap). */
	async topReactedPosts(
		postIds: readonly string[],
		limit = 5,
	): Promise<Array<Readonly<{ postId: string; score: number }>>> {
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return []
		const rows = await this.db
			.select({
				postId: reactions.postId,
				score: sql<number>`sum(case when ${reactions.kind} = 'useful' then 3 else 1 end)::int`,
			})
			.from(reactions)
			.where(inArray(reactions.postId, ids))
			.groupBy(reactions.postId)
			.orderBy(desc(sql`sum(case when ${reactions.kind} = 'useful' then 3 else 1 end)`))
			.limit(Math.min(Math.max(1, limit), 20))
		return rows.map((row) => ({ postId: row.postId, score: row.score }))
	}

	start(): void {
		// Reactions stay counted, as Ghost's. One Ghost already gave on the same post is dropped.
		this.onDispose(
			this.forum.registerUserRemoval({
				id: `${REACTIONS_EXT_ID}.removal`,
				remove: ({ userId, ghostId }) =>
					this.db.transaction(async (tx) => {
						const mine = await tx
							.select({ postId: reactions.postId })
							.from(reactions)
							.where(eq(reactions.userId, userId))
						const clashes =
							mine.length === 0
								? []
								: await tx
										.select({ postId: reactions.postId, kind: reactions.kind })
										.from(reactions)
										.where(
											and(
												eq(reactions.userId, ghostId),
												inArray(
													reactions.postId,
													mine.map((row) => row.postId),
												),
											),
										)
						for (const clash of clashes) {
							// oxlint-disable-next-line no-await-in-loop -- rare, and inside one transaction.
							await tx
								.delete(reactions)
								.where(
									and(
										eq(reactions.userId, userId),
										eq(reactions.postId, clash.postId),
										eq(reactions.kind, clash.kind),
									),
								)
						}
						await tx.update(reactions).set({ userId: ghostId }).where(eq(reactions.userId, userId))
					}),
			}),
		)
		this.onDispose(
			this.forum.registerEntityExtension({
				id: REACTIONS_EXT_ID,
				entity: 'post',
				load: (postIds, viewer) => this.summaries(postIds, viewer),
			}),
		)
		this.onDispose(
			this.forum.registerEntityExtension({
				id: REACTIONS_EXT_ID,
				entity: 'thread',
				load: (threadIds) => this.threadSettings(threadIds),
			}),
		)
		this.onDispose(this.forum.registerUiSlots({ id: REACTIONS_EXT_ID, slots: ['post.reactions'] }))
		this.onDispose(
			this.api.registerExtAction({
				extId: REACTIONS_EXT_ID,
				action: 'react',
				method: 'POST',
				login: true,
				input: ReactInput,
				output: ReactionSummary,
				handle: ({ principal, input }) =>
					this.react(principal, input.postId, input.on, input.kind ?? 'like'),
			}),
		)
	}

	/** Whether 「有用」 is on in a category, by its slug. */
	usefulIn(categorySlug: string): boolean {
		return this.config.usefulCategories.includes(categorySlug.toLowerCase())
	}

	/** For every given thread, whether its posts offer 「有用」 (its category is listed), in one query. */
	async threadSettings(threadIds: readonly string[]): Promise<Map<string, ThreadReactions>> {
		const slugs = await this.forum.threadCategorySlugs(threadIds)
		return new Map(
			[...slugs].map(([threadId, slug]) => [threadId, { useful: this.usefulIn(slug) }]),
		)
	}

	/** The reaction summary of every given post as the viewer sees it, in one query. */
	async summaries(
		postIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, ReactionSummary>> {
		const summaries = new Map<string, ReactionSummary>(postIds.map((postId) => [postId, none()]))
		if (postIds.length === 0) return summaries
		const mine =
			viewer.userId === null
				? sql<boolean>`false`
				: sql<boolean>`coalesce(bool_or(${reactions.userId} = ${viewer.userId}), false)`
		const rows = await this.db
			.select({ postId: reactions.postId, kind: reactions.kind, count: count(), reacted: mine })
			.from(reactions)
			.where(and(inArray(reactions.postId, [...postIds]), inArray(reactions.kind, REACTION_KINDS)))
			.groupBy(reactions.postId, reactions.kind)
		for (const row of rows) {
			const current = summaries.get(row.postId) ?? none()
			const tally: Tally = { count: row.count, reacted: row.reacted }
			summaries.set(
				row.postId,
				row.kind === 'useful' ? { ...current, useful: tally } : { ...current, ...tally },
			)
		}
		return summaries
	}

	/**
	 * Sets whether the principal gives a post a reaction (a like by default) and returns the post's
	 * new summary. The core decides whether the post can be seen and reacted to; the write itself
	 * is idempotent, so a retry after a lost answer is safe.
	 */
	async react(
		principal: Principal,
		postId: string,
		on: boolean,
		kind: ReactionKind = 'like',
	): Promise<ForumResult<ReactionSummary>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locatePost(principal, postId)
		if (located.isErr()) return Result.err(located.error)
		if (!this.forum.can(principal, 'post.react', located.value.resource)) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		// 「有用」 only where it is on; withdrawing one given before it was turned off still works.
		if (kind === 'useful' && on) {
			const slug = (await this.forum.threadCategorySlugs([located.value.threadId])).get(
				located.value.threadId,
			)
			if (slug === undefined || !this.usefulIn(slug)) {
				return Result.err(failure('forbidden', 'reactions.useful_off'))
			}
		}
		const key = and(
			eq(reactions.postId, located.value.postId),
			eq(reactions.userId, userId),
			eq(reactions.kind, kind),
		)
		const touched = on
			? await this.db
					.insert(reactions)
					.values({ postId: located.value.postId, userId, kind })
					.onConflictDoNothing()
					.returning({ postId: reactions.postId })
			: await this.db.delete(reactions).where(key).returning({ postId: reactions.postId })
		const changed = touched.length > 0
		// Reactions count towards the thread's place in "hot"; a repeated call changes nothing.
		const points = kind === 'useful' ? this.config.usefulWeight : this.config.likeWeight
		if (changed && points > 0) {
			await this.forum.adjustEngagement(located.value.threadId, on ? points : -points)
		}
		if (changed) {
			const event: ReactionChangeEvent = {
				postId: located.value.postId,
				threadId: located.value.threadId,
				postAuthorId: located.value.authorId,
				actorId: userId,
				kind,
				on,
			}
			await Promise.all(
				[...this.listeners].map(async (listener) => {
					try {
						await listener(event)
					} catch (error) {
						this.log.error('reaction listener failed', { error, postId: event.postId })
					}
				}),
			)
		}
		const summary = (await this.summaries([located.value.postId], principal)).get(
			located.value.postId,
		)
		return Result.ok(summary ?? none())
	}
}

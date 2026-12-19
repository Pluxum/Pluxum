import { definePlugin } from '@pluxum/sdk'
import { FEATURE_IDS, ForumPostsConfig, type FeatureId } from './config.ts'
import { postsTables } from './database.ts'
import { DraftsFeature } from './features/drafts.ts'
import type { Feature, FeatureHost } from './features/feature.ts'
import { MentionsFeature } from './features/mentions.ts'
import { OutlineFeature } from './features/outline.ts'
import { ReactionsFeature, type ReactionChangeEvent } from './features/reactions.ts'
import { ReadsFeature } from './features/reads.ts'
import { ReviveFeature } from './features/revive.ts'
import { SolvedFeature, type SolutionChangeEvent } from './features/solved.ts'
import { migrationsDirOf } from './migrations-dir.ts'

export {
	FEATURE_IDS,
	ForumPostsConfig,
	ForumReactionsConfig,
	ForumReviveConfig,
	type FeatureId,
} from './config.ts'
export { postsSchema, postsTables, type PostsTables } from './database.ts'
export * from './features/drafts.ts'
export * from './features/mentions.ts'
export * from './features/outline.ts'
export * from './features/reactions.ts'
export * from './features/reads.ts'
export * from './features/revive.ts'
export * from './features/solved.ts'
export * from './quotes/index.ts'
// Both solved and quotes export an `excerptOf`: the unqualified name stays with solved (the older
// export of this package), the quotes one is available as `quoteExcerptOf`.
export { excerptOf } from './features/solved.ts'
export { excerptOf as quoteExcerptOf } from './quotes/index.ts'
export * from './annotations/index.ts'
export * from './forks/index.ts'
export * from './tags/index.ts'
export * from './collections/index.ts'
export * from './bounty/index.ts'
export * from './weather/index.ts'

export const POSTS_MIGRATIONS_DIR = migrationsDirOf('posts')

/** The `posts` service: what other plugins (trust, bounty, digest, agents) use. */
export type PostsApi = Readonly<{
	/** Subscribes to reaction toggles. Hand the disposer to the caller's `ctx.onDispose`. */
	registerReactionListener(
		listener: (event: ReactionChangeEvent) => void | Promise<void>,
	): () => void
	/** Reactions received on posts by `userId`, optionally since an ISO instant. */
	receivedCounts(
		userId: string,
		sinceIso?: string,
	): Promise<Readonly<{ likes: number; useful: number }>>
	/** The most reacted of the given posts. */
	topReactedPosts(
		postIds: readonly string[],
		limit?: number,
	): Promise<Array<Readonly<{ postId: string; score: number }>>>
	/** Subscribes to accepted-answer changes. Hand the disposer to the caller's `ctx.onDispose`. */
	registerSolutionListener(
		listener: (event: SolutionChangeEvent) => void | Promise<void>,
	): () => void
	/** How many accepted answers `userId` wrote. */
	acceptedCountByUser(userId: string): Promise<number>
}>

declare module '@pluxum/sdk' {
	interface Services {
		posts: PostsApi
	}
}

/**
 * Pluxum Interactions: what people do on and around posts, in one plugin with one database.
 *
 * - reactions: likes and 「有用」, counted towards 「热门」;
 * - solved: accepted answers;
 * - reads: unread markers;
 * - drafts: drafts kept on the server;
 * - revive: 「老帖被顶起」;
 * - mentions: @mentions with suggestions and notices;
 * - outline: the floor timeline beside threads.
 *
 * Each feature has a switch in the config; data of a switched-off feature stays stored. The ext
 * IDs (`forum-reactions`, …) are those of the plugins this one replaced.
 *
 * This package also holds the plugins quotes, annotations, forks, tags, collections, bounty and
 * weather, each with its own class, ID and schema; they are exported from here too.
 */
export class ForumPostsPlugin extends definePlugin({
	id: 'posts',
	inject: ['forum', 'api'],
	provides: 'posts',
	config: ForumPostsConfig,
	database: postsTables,
}) {
	override setup(): PostsApi {
		const host: FeatureHost = {
			forum: this.forum,
			api: this.api,
			db: this.ctx.db,
			log: this.ctx.log,
			config: this.ctx.config,
			onDispose: (dispose) => this.ctx.onDispose(dispose),
		}
		const reactions = new ReactionsFeature(host)
		const solved = new SolvedFeature(host)
		const features: Readonly<Record<FeatureId, Feature>> = {
			reactions,
			solved,
			reads: new ReadsFeature(host),
			drafts: new DraftsFeature(host),
			revive: new ReviveFeature(host),
			mentions: new MentionsFeature(host),
			outline: new OutlineFeature(host),
		}
		// No `onConfigChange`: the runtime restarts this plugin (and its dependents) on a change.
		for (const id of FEATURE_IDS) {
			if (this.ctx.config.features[id]) features[id].start()
		}
		return {
			registerReactionListener: (listener) => reactions.registerReactionListener(listener),
			receivedCounts: (userId, sinceIso) => reactions.receivedCounts(userId, sinceIso),
			topReactedPosts: (postIds, limit) => reactions.topReactedPosts(postIds, limit),
			registerSolutionListener: (listener) => solved.registerSolutionListener(listener),
			acceptedCountByUser: (userId) => solved.acceptedCountByUser(userId),
		}
	}
}

export default ForumPostsPlugin

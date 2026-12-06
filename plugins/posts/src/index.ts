import { ForumApiPlugin } from '@pluxum/api'
import { ForumCorePlugin } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import { FEATURE_IDS, ForumPostsConfig, type FeatureId } from './config'
import { PostsDatabase } from './database'
import { DraftsFeature } from './features/drafts'
import type { Feature, FeatureHost } from './features/feature'
import { MentionsFeature } from './features/mentions'
import { OutlineFeature } from './features/outline'
import { ReactionsFeature, type ReactionChangeEvent } from './features/reactions'
import { ReadsFeature } from './features/reads'
import { ReviveFeature } from './features/revive'
import { SolvedFeature, type SolutionChangeEvent } from './features/solved'
import { PostsWorkbench } from './workbench'

export { ForumPostsConfig, FEATURE_IDS, type FeatureId } from './config'
export * from './features/drafts'
export * from './features/mentions'
export * from './features/outline'
export * from './features/reactions'
export * from './features/reads'
export * from './features/revive'
export * from './features/solved'

const WorkbenchRef = defineServiceRef<Workbench>()

const FEATURE_LABELS: Readonly<Record<FeatureId, string>> = {
	reactions: '点赞与「有用」',
	solved: '采纳答案',
	reads: '未读标记',
	drafts: '草稿同步',
	revive: '老帖被顶起',
	mentions: '@提及',
	outline: '楼层时间线',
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
 * Each feature has a switch in the config and starts or stops on its own when it changes; data of
 * a stopped feature stays stored. The ext IDs (`forum-reactions`, …) are those of the plugins this
 * one replaced, whose rows its first migration copies over.
 */
// PGlite compiles its WASM module on first use, which can exceed the default start timeout.
@Plugin({ displayName: 'Pluxum Interactions', startTimeoutMs: 30_000 })
export class ForumPostsPlugin extends BasePlugin {
	private readonly config = this.configs.use(ForumPostsConfig)
	private database!: PluginDatabaseHandle<typeof PostsDatabase>
	private features!: Readonly<{
		reactions: ReactionsFeature
		solved: SolvedFeature
		reads: ReadsFeature
		drafts: DraftsFeature
		revive: ReviveFeature
		mentions: MentionsFeature
		outline: OutlineFeature
	}>
	/** Disposers of the running features. */
	private readonly running = new Map<FeatureId, Array<() => void>>()

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(PostsDatabase)
		const host: FeatureHost = {
			core: this.core,
			api: this.api,
			database: () => this.database,
			logger: this.ctx.logger,
			config: () => this.config,
		}
		this.features = {
			reactions: new ReactionsFeature(host),
			solved: new SolvedFeature(host),
			reads: new ReadsFeature(host),
			drafts: new DraftsFeature(host),
			revive: new ReviveFeature(host),
			mentions: new MentionsFeature(host),
			outline: new OutlineFeature(host),
		}
		this.apply(this.config.features)
		this.configs.onUpdate(this.config, ({ desired }) => {
			this.apply(v.parse(ForumPostsConfig, desired).features)
		})
		this.ctx.effects.defer(() => {
			for (const id of this.running.keys()) this.stop(id)
		})
		this.ctx.service(WorkbenchRef)?.publish(PostsWorkbench, {
			interactions: () => ({
				load: async () => ({
					features: {
						on: FEATURE_IDS.filter((id) => this.running.has(id)).map((id) => FEATURE_LABELS[id]),
					},
					reactions: await this.features.reactions.status(),
					revive: await this.features.revive.status(),
				}),
			}),
		})
	}

	/** Starts the features switched on and stops the ones switched off. */
	private apply(switches: ForumPostsConfig['features']): void {
		for (const id of FEATURE_IDS) {
			if (switches[id] && !this.running.has(id)) {
				const feature: Feature = this.features[id]
				this.running.set(id, feature.start())
			} else if (!switches[id]) {
				this.stop(id)
			}
		}
	}

	private stop(id: FeatureId): void {
		const disposers = this.running.get(id)
		if (!disposers) return
		this.running.delete(id)
		for (const dispose of disposers.toReversed()) {
			try {
				dispose()
			} catch (error) {
				this.ctx.logger.error('stopping a feature failed', { error, feature: id })
			}
		}
	}

	// ── For other plugins ──────────────────────────────────────────────────────────────────

	/** Subscribes to reaction toggles (trust, bounty). The disposer goes to the caller's effects. */
	registerReactionListener(
		listener: (event: ReactionChangeEvent) => void | Promise<void>,
	): () => void {
		return this.features.reactions.registerReactionListener(listener)
	}

	/** Reactions received on posts by `userId`, optionally since an ISO instant. */
	receivedCounts(
		userId: string,
		sinceIso?: string,
	): Promise<Readonly<{ likes: number; useful: number }>> {
		return this.features.reactions.receivedCounts(userId, sinceIso)
	}

	/** The most reacted of the given posts. */
	topReactedPosts(
		postIds: readonly string[],
		limit?: number,
	): Promise<Array<Readonly<{ postId: string; score: number }>>> {
		return this.features.reactions.topReactedPosts(postIds, limit)
	}

	/** Subscribes to accepted-answer changes (bounty). The disposer goes to the caller's effects. */
	registerSolutionListener(
		listener: (event: SolutionChangeEvent) => void | Promise<void>,
	): () => void {
		return this.features.solved.registerSolutionListener(listener)
	}

	/** How many accepted answers `userId` wrote. */
	acceptedCountByUser(userId: string): Promise<number> {
		return this.features.solved.acceptedCountByUser(userId)
	}
}

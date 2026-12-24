import type { ForumApiService } from '@pluxum/core'
import type { Principal } from '@pluxum/domain'
import type { PluginContext, PluginDatabase, PluginJobs, PluginLogger, Services } from '@pluxum/sdk'
import type { ForumModesConfig } from '../config.ts'
import type { ModesTables } from '../database.ts'

/** What a feature of Pluxum Thread Modes borrows from the plugin that runs it. */
export type FeatureHost = Readonly<{
	forum: Services['forum']
	api: ForumApiService
	db: PluginDatabase<ModesTables>
	jobs: PluginJobs
	log: PluginLogger
	config: ForumModesConfig
	onDispose: PluginContext['onDispose']
}>

/**
 * One feature of Pluxum Thread Modes (polls, wiki floors, …). `start` registers what it contributes
 * to the forum and hands any non-`register*` cleanup to `onDispose`.
 */
export abstract class Feature {
	/** Who started a thread never changes, so it is looked up once. */
	private readonly starters = new Map<string, string>()

	constructor(protected readonly host: FeatureHost) {}

	protected get forum(): Services['forum'] {
		return this.host.forum
	}

	protected get api(): ForumApiService {
		return this.host.api
	}

	protected get db(): PluginDatabase<ModesTables> {
		return this.host.db
	}

	protected get jobs(): PluginJobs {
		return this.host.jobs
	}

	protected get log(): PluginLogger {
		return this.host.log
	}

	/** Who really started a thread; DTOs show an anonymous author as someone else. */
	protected async starterOf(threadId: string): Promise<string | null> {
		const known = this.starters.get(threadId)
		if (known !== undefined) return known
		const opening = await this.forum.openingPostIdOf(threadId)
		const authorId =
			opening === null ? null : ((await this.forum.postSnapshot(opening))?.authorId ?? null)
		if (authorId !== null) this.starters.set(threadId, authorId)
		return authorId
	}

	/** The anonymous threads among `threadIds` the viewer started, which their DTOs cannot tell. */
	protected async ownAnonymousThreads(
		threadIds: readonly string[],
		viewer: Principal,
	): Promise<string[]> {
		if (viewer.userId === null) return []
		const anonymous = [...(await this.forum.anonymousThreadIds(threadIds))]
		const starters = await Promise.all(anonymous.map((id) => this.starterOf(id)))
		return anonymous.filter((_, index) => starters[index] === viewer.userId)
	}

	protected onDispose(dispose: () => void | Promise<void>): void {
		this.host.onDispose(dispose)
	}

	abstract start(): void | Promise<void>
}

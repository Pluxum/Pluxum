import type { ForumApiService } from '@pluxum/core'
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

	protected onDispose(dispose: () => void | Promise<void>): void {
		this.host.onDispose(dispose)
	}

	abstract start(): void | Promise<void>
}

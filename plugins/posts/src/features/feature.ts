import type { ForumApiService } from '@pluxum/core'
import type { PluginContext, PluginDatabase, PluginLogger, Services } from '@pluxum/sdk'
import type { ForumPostsConfig } from '../config.ts'
import type { PostsTables } from '../database.ts'

/** What a feature of Pluxum Interactions borrows from the plugin that runs it. */
export type FeatureHost = Readonly<{
	forum: Services['forum']
	api: ForumApiService
	db: PluginDatabase<PostsTables>
	log: PluginLogger
	config: ForumPostsConfig
	onDispose: PluginContext['onDispose']
}>

/**
 * One feature of Pluxum Interactions (reactions, accepted answers, …). `start` registers what it
 * contributes to the forum and hands each disposer to `onDispose`; a feature that is switched off
 * is never started, but its data can still be read through the plugin's service.
 */
export abstract class Feature {
	constructor(protected readonly host: FeatureHost) {}

	protected get forum(): Services['forum'] {
		return this.host.forum
	}

	protected get api(): ForumApiService {
		return this.host.api
	}

	protected get db(): PluginDatabase<PostsTables> {
		return this.host.db
	}

	protected get log(): PluginLogger {
		return this.host.log
	}

	protected onDispose(dispose: () => void): void {
		this.host.onDispose(dispose)
	}

	abstract start(): void
}

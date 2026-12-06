import type { ForumApiPlugin } from '@pluxum/api'
import type { ForumCorePlugin } from '@pluxum/core'
import type { PluginDatabaseHandle } from '@pluxel/services/pg'
import type { PostsDatabase } from '../database'

/** The settings features read, as the plugin's live config holds them. */
export type FeatureSettings = Readonly<{
	reactions: Readonly<{
		likeWeight: number
		usefulWeight: number
		usefulCategories: readonly string[]
	}>
	revive: Readonly<{ dormantDays: number }>
}>

/** What a feature of Pluxum Interactions borrows from the plugin that runs it. */
export type FeatureHost = Readonly<{
	core: ForumCorePlugin
	api: ForumApiPlugin
	database: () => PluginDatabaseHandle<typeof PostsDatabase>
	logger: Readonly<{ error: (message: string, properties?: Record<string, unknown>) => void }>
	config: () => FeatureSettings
}>

/**
 * One feature of Pluxum Interactions (reactions, accepted answers, …). `start` registers what it
 * contributes to the forum and returns the disposers, so each can be switched on and off alone.
 */
export abstract class Feature {
	constructor(protected readonly host: FeatureHost) {}

	protected get core(): ForumCorePlugin {
		return this.host.core
	}

	protected get api(): ForumApiPlugin {
		return this.host.api
	}

	protected get database(): PluginDatabaseHandle<typeof PostsDatabase> {
		return this.host.database()
	}

	protected get logger(): FeatureHost['logger'] {
		return this.host.logger
	}

	abstract start(): Array<() => void>
}

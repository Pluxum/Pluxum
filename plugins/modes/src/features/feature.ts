import type { ForumApiPlugin } from '@pluxum/api'
import type { ForumCorePlugin } from '@pluxum/core'
import type { PluginDatabaseHandle } from '@pluxel/services/pg'
import type { ForumModesConfig } from '../config'
import type { ModesDatabase } from '../database'

type DeepReadonly<T> = T extends readonly (infer U)[]
	? readonly DeepReadonly<U>[]
	: T extends object
		? { readonly [K in keyof T]: DeepReadonly<T[K]> }
		: T

/** The settings features read, as the plugin's live config holds them. */
export type FeatureSettings = DeepReadonly<ForumModesConfig>

/** What a feature of Pluxum Thread Modes borrows from the plugin that runs it. */
export type FeatureHost = Readonly<{
	core: ForumCorePlugin
	api: ForumApiPlugin
	database: () => PluginDatabaseHandle<typeof ModesDatabase>
	logger: Readonly<{
		error: (message: string, properties?: Record<string, unknown>) => void
		warn: (message: string, properties?: Record<string, unknown>) => void
	}>
	config: () => FeatureSettings
}>

/**
 * One feature of Pluxum Thread Modes (polls, wiki floors, …). `start` registers what it contributes
 * to the forum and returns the disposers, so each can be switched on and off alone.
 */
export abstract class Feature {
	constructor(protected readonly host: FeatureHost) {}

	protected get core(): ForumCorePlugin {
		return this.host.core
	}

	protected get api(): ForumApiPlugin {
		return this.host.api
	}

	protected get database(): PluginDatabaseHandle<typeof ModesDatabase> {
		return this.host.database()
	}

	protected get logger(): FeatureHost['logger'] {
		return this.host.logger
	}

	abstract start(): Promise<Array<() => void>>

	/** Called after a saved config change while the feature runs. */
	configChanged(): Promise<void> {
		return Promise.resolve()
	}
}

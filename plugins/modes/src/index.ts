import { resolve } from 'node:path'
import { definePlugin } from '@pluxum/sdk'
import { FEATURE_IDS, ForumModesConfig, type FeatureId } from './config.ts'
import { modesTables } from './database.ts'
import { AnonymousFeature } from './features/anonymous.ts'
import type { Feature, FeatureHost } from './features/feature.ts'
import { LiveFeature } from './features/live.ts'
import { PollsFeature } from './features/polls.ts'
import { ScheduleFeature } from './features/schedule.ts'
import { WikiFeature } from './features/wiki.ts'

export { FEATURE_IDS, FEATURE_LABELS, ForumModesConfig, type FeatureId } from './config.ts'
export { modesSchema, modesTables, type ModesTables } from './database.ts'
export * from './features/anonymous.ts'
export * from './features/live.ts'
export * from './features/polls.ts'
export * from './features/schedule.ts'
export * from './features/wiki.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const MODES_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')

/** What other parts of the host may ask of the running modes plugin (`Services['modes']`). */
export type ModesApi = Readonly<{
	/** Publishes due scheduled posts and opens due time capsules now instead of at the next minute. */
	runScheduled(): Promise<Readonly<{ published: number; unlocked: number }>>
}>

declare module '@pluxum/sdk' {
	interface Services {
		modes: ModesApi
	}
}

/**
 * Pluxum Thread Modes: ways a thread can work beyond plain replies, in one plugin with one
 * database: polls, wiki floors, live threads, scheduled posts and time capsules, and treehole
 * aliases. Each feature has a switch in the config; data of a switched-off feature stays stored.
 */
export class ForumModesPlugin extends definePlugin({
	id: 'modes',
	inject: ['forum', 'api'],
	provides: 'modes',
	config: ForumModesConfig,
	database: modesTables,
}) {
	override async setup(): Promise<ModesApi> {
		const host: FeatureHost = {
			forum: this.forum,
			api: this.api,
			db: this.ctx.db,
			jobs: this.ctx.jobs,
			log: this.ctx.log,
			config: this.ctx.config,
			onDispose: (dispose) => this.ctx.onDispose(dispose),
		}
		const schedule = new ScheduleFeature(host)
		const features: Readonly<Record<FeatureId, Feature>> = {
			polls: new PollsFeature(host),
			wiki: new WikiFeature(host),
			live: new LiveFeature(host),
			schedule,
			anonymous: new AnonymousFeature(host),
		}
		// No `onConfigChange`: the runtime restarts this plugin on a change.
		for (const id of FEATURE_IDS) {
			if (this.ctx.config.features[id]) {
				// oxlint-disable-next-line no-await-in-loop -- few features, started in order.
				await features[id].start()
			}
		}
		return {
			runScheduled: async () => {
				if (!this.ctx.config.features.schedule) {
					throw new Error('Scheduled posts are switched off in the modes plugin')
				}
				return schedule.tick()
			},
		}
	}
}

export default ForumModesPlugin

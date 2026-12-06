import { ForumApiPlugin } from '@pluxum/api'
import { ForumCorePlugin } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import { FEATURE_IDS, FEATURE_LABELS, ForumModesConfig, type FeatureId } from './config'
import { ModesDatabase } from './database'
import { AnonymousFeature } from './features/anonymous'
import type { Feature, FeatureHost } from './features/feature'
import { LiveFeature } from './features/live'
import { PollsFeature } from './features/polls'
import { ScheduleFeature } from './features/schedule'
import { WikiFeature } from './features/wiki'
import { ModesWorkbench } from './workbench'

export { ForumModesConfig, FEATURE_IDS, type FeatureId } from './config'
export * from './features/anonymous'
export * from './features/live'
export * from './features/polls'
export * from './features/schedule'
export * from './features/wiki'

const WorkbenchRef = defineServiceRef<Workbench>()

/**
 * Pluxum Thread Modes: ways a thread can work beyond plain replies, in one plugin with one
 * database: polls, wiki floors, live threads, scheduled posts and time capsules, and treehole
 * aliases. Each feature has a switch in the config and starts or stops on its own; data of a
 * stopped feature stays stored. The ext IDs are those of the plugins this one replaced, whose rows
 * its first migration copies over.
 */
// PGlite compiles its WASM module on first use, which can exceed the default start timeout.
@Plugin({ displayName: 'Pluxum Thread Modes', startTimeoutMs: 30_000 })
export class ForumModesPlugin extends BasePlugin {
	private readonly config = this.configs.use(ForumModesConfig)
	private database!: PluginDatabaseHandle<typeof ModesDatabase>
	private features!: Readonly<{
		polls: PollsFeature
		wiki: WikiFeature
		live: LiveFeature
		schedule: ScheduleFeature
		anonymous: AnonymousFeature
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
		this.database = await this.ctx.service(Pg).use(ModesDatabase)
		const host: FeatureHost = {
			core: this.core,
			api: this.api,
			database: () => this.database,
			logger: this.ctx.logger,
			config: () => this.config,
		}
		this.features = {
			polls: new PollsFeature(host),
			wiki: new WikiFeature(host),
			live: new LiveFeature(host),
			schedule: new ScheduleFeature(host),
			anonymous: new AnonymousFeature(host),
		}
		await this.apply(this.config.features)
		this.configs.onUpdate(this.config, async ({ desired }) => {
			await this.apply(v.parse(ForumModesConfig, desired).features)
			await Promise.all(
				[...this.running.keys()].map((id) =>
					this.features[id].configChanged().catch((error: unknown) => {
						this.ctx.logger.error('applying the config failed', { error, feature: id })
					}),
				),
			)
		})
		this.ctx.effects.defer(() => {
			for (const id of this.running.keys()) this.stop(id)
		})
		this.ctx.service(WorkbenchRef)?.publish(ModesWorkbench, {
			modes: () => ({
				load: async () => ({
					features: {
						on: FEATURE_IDS.filter((id) => this.running.has(id)).map((id) => FEATURE_LABELS[id]),
					},
					polls: await this.features.polls.status(),
					wiki: await this.features.wiki.status(),
					live: await this.features.live.status(),
					schedule: await this.features.schedule.status(),
					anonymous: await this.features.anonymous.status(),
				}),
				actions: {
					tickNow: async () => {
						const res = await this.features.schedule.tick()
						return {
							ok: true,
							message: `已发布 ${res.published} 篇定时帖，解封 ${res.unlocked} 个时间胶囊`,
						}
					},
				},
			}),
		})
	}

	/** Publishes due scheduled posts and unlocks due time capsules now, as the timer does. */
	tick(nowMs = Date.now()): Promise<Readonly<{ published: number; unlocked: number }>> {
		return this.features.schedule.tick(nowMs)
	}

	/** Starts the features switched on and stops the ones switched off. */
	private async apply(switches: ForumModesConfig['features']): Promise<void> {
		for (const id of FEATURE_IDS) {
			if (switches[id] && !this.running.has(id)) {
				const feature: Feature = this.features[id]
				// oxlint-disable-next-line no-await-in-loop -- few features, started in order.
				this.running.set(id, await feature.start())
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
}

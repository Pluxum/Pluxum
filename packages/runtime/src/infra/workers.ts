import type { PluginWorkers } from '@pluxum/sdk'
import { Tinypool } from 'tinypool'

export interface RuntimeWorkersOptions {
	readonly entries: Readonly<Record<string, string>>
	readonly minThreads?: number
	readonly maxThreads?: number
}

/** Lazy `tinypool` worker pool wrapper for CPU-heavy tasks (e.g. OG images, large markdown). */
export class RuntimeWorkersManager {
	private readonly options: RuntimeWorkersOptions
	private pool?: Tinypool

	private readonly entries: ReadonlyMap<string, string>

	constructor(options: RuntimeWorkersOptions) {
		this.options = options
		this.entries = new Map(Object.entries(options.entries))
	}

	private getOrCreatePool(): Tinypool {
		if (!this.pool) {
			// Tinypool takes an explicit `maxThreads: undefined` as the limit itself and then never
			// starts a worker, so every task waits forever; leave the key out to get its default.
			const { maxThreads } = this.options
			this.pool = new Tinypool({
				minThreads: this.options.minThreads ?? 0,
				...(maxThreads === undefined ? {} : { maxThreads }),
			})
		}
		return this.pool
	}

	forPlugin(pluginId: string): PluginWorkers {
		return {
			run: async <TResult = unknown>(
				taskName: string,
				...args: readonly unknown[]
			): Promise<TResult> => {
				const filename = this.entries.get(pluginId)
				if (!filename) throw new Error(`No worker registered for plugin ${pluginId}`)
				const pool = this.getOrCreatePool()
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- worker result shape is defined by caller
				return (await pool.run(
					{ pluginId, taskName, args },
					{ filename, name: taskName },
				)) as TResult
			},
		}
	}

	async close(): Promise<void> {
		if (!this.pool) return
		const pool = this.pool
		this.pool = undefined
		await pool.destroy()
	}
}

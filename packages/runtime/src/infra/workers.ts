import type { PluginWorkers } from '@pluxum/sdk'
import { Tinypool } from 'tinypool'

export interface RuntimeWorkersOptions {
	readonly filename?: string
	readonly minThreads?: number
	readonly maxThreads?: number
}

/** Lazy `tinypool` worker pool wrapper for CPU-heavy tasks (e.g. OG images, large markdown). */
export class RuntimeWorkersManager {
	private readonly options: RuntimeWorkersOptions
	private pool?: Tinypool

	constructor(options: RuntimeWorkersOptions = {}) {
		this.options = options
	}

	private getOrCreatePool(): Tinypool {
		if (!this.options.filename) {
			throw new Error('RuntimeWorkersManager requires a worker entry filename')
		}
		if (!this.pool) {
			this.pool = new Tinypool({
				filename: this.options.filename,
				minThreads: this.options.minThreads ?? 0,
				maxThreads: this.options.maxThreads,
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
				const pool = this.getOrCreatePool()
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- worker result shape is defined by caller
				return (await pool.run({ pluginId, taskName, args }, { name: taskName })) as TResult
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

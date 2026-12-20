import { monitorEventLoopDelay, performance } from 'node:perf_hooks'

type EventLoopDelayHistogram = ReturnType<typeof monitorEventLoopDelay>

export interface EventLoopMonitorOptions {
	/** Sampling resolution in milliseconds. Defaults to `20`. */
	readonly resolutionMs?: number
}

export interface EventLoopSnapshot {
	readonly enabled: boolean
	/** Sampling interval used by `monitorEventLoopDelay`; baseline included in raw readings. */
	readonly resolutionMs?: number
	readonly minMs: number
	readonly maxMs: number
	readonly meanMs: number
	readonly p50Ms: number
	readonly p95Ms: number
	readonly p99Ms: number
}

function nsToMs(ns: number): number {
	if (!Number.isFinite(ns) || ns < 0) return 0
	return ns / 1_000_000
}

/**
 * Tracks main-thread event loop lag via `node:perf_hooks`'s
 * `monitorEventLoopDelay`.
 */
export class EventLoopMonitor {
	readonly #histogram: EventLoopDelayHistogram
	readonly #resolutionMs: number
	#enabled = false

	constructor(options: EventLoopMonitorOptions = {}) {
		const resolution = options.resolutionMs ?? 20
		if (!Number.isFinite(resolution) || resolution <= 0) {
			throw new RangeError(`EventLoopMonitor resolutionMs must be positive, got ${resolution}`)
		}
		this.#resolutionMs = resolution
		this.#histogram = monitorEventLoopDelay({ resolution })
	}

	get enabled(): boolean {
		return this.#enabled
	}

	start(): void {
		if (this.#enabled) return
		this.#histogram.enable()
		this.#enabled = true
	}

	stop(): void {
		if (!this.#enabled) return
		this.#histogram.disable()
		this.#enabled = false
	}

	reset(): void {
		this.#histogram.reset()
	}

	snapshot(): EventLoopSnapshot {
		const min = this.#histogram.min
		const max = this.#histogram.max
		const mean = this.#histogram.mean
		// Node's IntervalHistogram leaves min at INT64_MAX and max at 0 before the first sample.
		if (!Number.isFinite(max) || max < 0 || !Number.isFinite(min) || min > max) {
			return {
				enabled: this.#enabled,
				resolutionMs: this.#resolutionMs,
				minMs: 0,
				maxMs: 0,
				meanMs: 0,
				p50Ms: 0,
				p95Ms: 0,
				p99Ms: 0,
			}
		}
		return {
			enabled: this.#enabled,
			resolutionMs: this.#resolutionMs,
			minMs: nsToMs(min),
			maxMs: nsToMs(max),
			meanMs: nsToMs(mean),
			p50Ms: nsToMs(this.#histogram.percentile(50)),
			p95Ms: nsToMs(this.#histogram.percentile(95)),
			p99Ms: nsToMs(this.#histogram.percentile(99)),
		}
	}
}

export type PluginMetricKind = 'hook' | 'action' | 'extension' | 'job' | (string & {})

export interface OperationMetricSnapshot {
	readonly pluginId: string
	readonly kind: string
	readonly name: string
	readonly count: number
	readonly errorCount: number
	readonly totalMs: number
	readonly maxMs: number
	readonly avgMs: number
	readonly lastError: string | null
	readonly lastErrorAt: string | null
}

export interface PluginMetricSummary {
	readonly pluginId: string
	readonly count: number
	readonly errorCount: number
	readonly totalMs: number
	readonly maxMs: number
	readonly avgMs: number
	readonly lastError: string | null
	readonly lastErrorAt: string | null
	readonly operations: readonly OperationMetricSnapshot[]
}

export interface SlowPluginsOptions {
	/** Minimum `maxMs` to qualify as slow (failing plugins are always included). Defaults to `0`. */
	readonly thresholdMs?: number
	/** Maximum number of plugin summaries returned. Defaults to `10`. */
	readonly limit?: number
}

export interface SlowPluginSummary {
	readonly pluginId: string
	readonly count: number
	readonly errorCount: number
	readonly totalMs: number
	readonly maxMs: number
	readonly avgMs: number
	readonly lastError: string | null
	readonly lastErrorAt: string | null
	readonly slowestOperation: OperationMetricSnapshot | null
}

interface MutableOperationMetric {
	readonly pluginId: string
	readonly kind: string
	readonly name: string
	count: number
	errorCount: number
	totalMs: number
	maxMs: number
	lastError: string | null
	lastErrorAt: string | null
}

function formatErrorMessage(error: unknown): string {
	if (error instanceof Error) return error.message || error.name
	if (typeof error === 'string') return error
	try {
		return String(error)
	} catch {
		return 'Unknown error'
	}
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return (
		(typeof value === 'object' || typeof value === 'function') &&
		value !== null &&
		'then' in value &&
		typeof Reflect.get(value, 'then') === 'function'
	)
}

function toOperationSnapshot(entry: MutableOperationMetric): OperationMetricSnapshot {
	return {
		pluginId: entry.pluginId,
		kind: entry.kind,
		name: entry.name,
		count: entry.count,
		errorCount: entry.errorCount,
		totalMs: entry.totalMs,
		maxMs: entry.maxMs,
		avgMs: entry.count > 0 ? entry.totalMs / entry.count : 0,
		lastError: entry.lastError,
		lastErrorAt: entry.lastErrorAt,
	}
}

/**
 * Aggregates per-plugin, per-operation invocation counts, error counts,
 * latency totals/maxima/averages, and last error metadata.
 */
export class PluginMetricsRegistry {
	readonly #entries = new Map<string, Map<string, MutableOperationMetric>>()

	record(
		pluginId: string,
		kind: PluginMetricKind,
		name: string,
		durationMs: number,
		error?: unknown,
	): void {
		const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0
		let pluginMap = this.#entries.get(pluginId)
		if (!pluginMap) {
			pluginMap = new Map()
			this.#entries.set(pluginId, pluginMap)
		}
		const opKey = `${kind}\0${name}`
		let entry = pluginMap.get(opKey)
		if (!entry) {
			entry = {
				pluginId,
				kind,
				name,
				count: 0,
				errorCount: 0,
				totalMs: 0,
				maxMs: 0,
				lastError: null,
				lastErrorAt: null,
			}
			pluginMap.set(opKey, entry)
		}
		entry.count += 1
		entry.totalMs += safeDuration
		if (safeDuration > entry.maxMs) entry.maxMs = safeDuration
		if (error !== undefined) {
			entry.errorCount += 1
			entry.lastError = formatErrorMessage(error)
			entry.lastErrorAt = new Date().toISOString()
		}
	}

	/**
	 * Executes a sync or async operation while recording its duration and any
	 * thrown/rejected error. Errors are always rethrown untouched.
	 */
	measure<T>(pluginId: string, kind: PluginMetricKind, name: string, fn: () => T): T {
		const start = performance.now()
		let result: T
		try {
			result = fn()
		} catch (error) {
			this.record(pluginId, kind, name, performance.now() - start, error)
			throw error
		}

		if (isPromiseLike(result)) {
			const wrapped = Promise.resolve(result).then(
				(value) => {
					this.record(pluginId, kind, name, performance.now() - start)
					return value
				},
				(error: unknown) => {
					this.record(pluginId, kind, name, performance.now() - start, error)
					throw error
				},
			)
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- preserves Promise<Awaited<T>> return type when fn returns a PromiseLike
			return wrapped as T
		}

		this.record(pluginId, kind, name, performance.now() - start)
		return result
	}

	reset(): void {
		this.#entries.clear()
	}

	snapshot(): readonly PluginMetricSummary[] {
		const summaries: PluginMetricSummary[] = []
		const pluginIds = [...this.#entries.keys()].toSorted()

		for (const pluginId of pluginIds) {
			const pluginMap = this.#entries.get(pluginId)
			if (!pluginMap) continue

			const operations = [...pluginMap.values()]
				.map(toOperationSnapshot)
				.toSorted((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))

			let count = 0
			let errorCount = 0
			let totalMs = 0
			let maxMs = 0
			let lastError: string | null = null
			let lastErrorAt: string | null = null

			for (const op of operations) {
				count += op.count
				errorCount += op.errorCount
				totalMs += op.totalMs
				if (op.maxMs > maxMs) maxMs = op.maxMs
				if (op.lastErrorAt !== null && (lastErrorAt === null || op.lastErrorAt >= lastErrorAt)) {
					lastErrorAt = op.lastErrorAt
					lastError = op.lastError
				}
			}

			summaries.push({
				pluginId,
				count,
				errorCount,
				totalMs,
				maxMs,
				avgMs: count > 0 ? totalMs / count : 0,
				lastError,
				lastErrorAt,
				operations,
			})
		}

		return summaries
	}

	slowPlugins(options: SlowPluginsOptions = {}): readonly SlowPluginSummary[] {
		const thresholdMs = options.thresholdMs ?? 0
		const limit = options.limit ?? 10
		if (limit <= 0) return []

		return this.snapshot()
			.filter((plugin) => plugin.maxMs >= thresholdMs || plugin.errorCount > 0)
			.map((plugin): SlowPluginSummary => {
				let slowestOperation: OperationMetricSnapshot | null = null
				for (const op of plugin.operations) {
					if (
						slowestOperation === null ||
						op.maxMs > slowestOperation.maxMs ||
						(op.maxMs === slowestOperation.maxMs && op.errorCount > slowestOperation.errorCount)
					) {
						slowestOperation = op
					}
				}
				return {
					pluginId: plugin.pluginId,
					count: plugin.count,
					errorCount: plugin.errorCount,
					totalMs: plugin.totalMs,
					maxMs: plugin.maxMs,
					avgMs: plugin.avgMs,
					lastError: plugin.lastError,
					lastErrorAt: plugin.lastErrorAt,
					slowestOperation,
				}
			})
			.toSorted(
				(a, b) =>
					b.maxMs - a.maxMs ||
					b.avgMs - a.avgMs ||
					b.errorCount - a.errorCount ||
					a.pluginId.localeCompare(b.pluginId),
			)
			.slice(0, limit)
	}
}

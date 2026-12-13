import type { PluginJobEnqueueOptions, PluginJobs, PluginLogger } from '@pluxum/sdk'
import { Cron } from 'croner'
import { PgBoss } from 'pg-boss'
import type { RuntimeDatabase } from '../db/driver.ts'

const MULTIPLIERS: Readonly<Record<string, number>> = {
	ms: 1,
	s: 1000,
	m: 60_000,
	h: 3_600_000,
	d: 86_400_000,
}

function parseIntervalMs(spec: string): number | null {
	const m = /^(\d+)(ms|s|m|h|d)$/.exec(spec.trim())
	if (!m || !m[2]) return null
	const unit = MULTIPLIERS[m[2]]
	return unit ? Number(m[1]) * unit : null
}

function intervalToCron(spec: string): string | null {
	const m = /^(\d+)(s|m|h)$/.exec(spec.trim())
	if (!m) return null
	const n = Number(m[1])
	if (n <= 0) return null
	if (m[2] === 's' && n < 60 && 60 % n === 0) return `*/${n} * * * * *`
	if (m[2] === 'm' && n < 60 && 60 % n === 0) return `0 */${n} * * * *`
	if (m[2] === 'h' && n < 24 && 24 % n === 0) return `0 0 */${n} * * *`
	return null
}

function pgBossCronOf(spec: string): string | null {
	const trimmed = spec.trim()
	if (trimmed.split(/\s+/).length === 5) return trimmed
	const m = /^(\d+)(m|h)$/.exec(trimmed)
	if (!m) return null
	const n = Number(m[1])
	if (m[2] === 'm' && n >= 1 && n < 60 && 60 % n === 0) return `*/${n} * * * *`
	if (m[2] === 'h' && n >= 1 && n < 24 && 24 % n === 0) return `0 */${n} * * *`
	return null
}

interface PluginJobScopeState {
	readonly memoryCleanups: Set<() => void>
	readonly queues: Set<string>
	readonly scheduledNames: Set<string>
	readonly workerIds: Map<string, string[]>
}

export interface RuntimeJobsOptions {
	readonly db?: RuntimeDatabase
	readonly enablePgBoss?: boolean
	readonly logger?: PluginLogger
}

/** Coordinates `pg-boss` persistent jobs on PG and `croner`/timer schedules in memory. */
export class RuntimeJobsManager {
	private readonly db?: RuntimeDatabase
	private readonly enablePgBoss: boolean
	private readonly logger?: PluginLogger
	private boss?: PgBoss
	private bossStartPromise?: Promise<PgBoss>
	private readonly createdQueues = new Set<string>()
	private readonly pluginScopes = new Map<string, PluginJobScopeState>()
	private readonly fallbackHandlers = new Map<string, (payload: unknown) => void | Promise<void>>()

	constructor(options: RuntimeJobsOptions = {}) {
		this.db = options.db
		this.enablePgBoss = options.enablePgBoss ?? options.db?.kind === 'pg'
		this.logger = options.logger
	}

	private getScope(pluginId: string): PluginJobScopeState {
		let scope = this.pluginScopes.get(pluginId)
		if (!scope) {
			scope = {
				memoryCleanups: new Set(),
				queues: new Set(),
				scheduledNames: new Set(),
				workerIds: new Map(),
			}
			this.pluginScopes.set(pluginId, scope)
		}
		return scope
	}

	private async ensureBoss(): Promise<PgBoss | null> {
		if (!this.enablePgBoss || !this.db || this.db.kind !== 'pg') return null
		if (this.boss) return this.boss
		if (this.bossStartPromise) return this.bossStartPromise
		const { pool, connectionString } = this.db
		if (!pool && !connectionString) return null

		this.bossStartPromise = (async () => {
			const boss = pool
				? new PgBoss({
						db: { executeSql: (text, values) => pool.query(text, values) },
						schema: 'pgboss',
					})
				: new PgBoss({ connectionString: connectionString ?? '', schema: 'pgboss' })
			boss.on('error', (error) => {
				this.logger?.error('pg-boss error', { error })
			})
			await boss.start()
			this.boss = boss
			return boss
		})()
		return this.bossStartPromise
	}

	private async ensureQueue(boss: PgBoss, queueName: string): Promise<void> {
		if (this.createdQueues.has(queueName)) return
		await boss.createQueue(queueName)
		this.createdQueues.add(queueName)
	}

	private recordWorker(pluginId: string, queueName: string, workerId: string): void {
		const scope = this.getScope(pluginId)
		const list = scope.workerIds.get(queueName) ?? []
		list.push(workerId)
		scope.workerIds.set(queueName, list)
		scope.queues.add(queueName)
	}

	private scheduleTimeout(pluginId: string, delayMs: number, fn: () => void): void {
		const scope = this.getScope(pluginId)
		const timer = setTimeout(
			() => {
				scope.memoryCleanups.delete(cleanup)
				fn()
			},
			Math.max(0, delayMs),
		)
		timer.unref?.()
		const cleanup = () => {
			clearTimeout(timer)
			scope.memoryCleanups.delete(cleanup)
		}
		scope.memoryCleanups.add(cleanup)
	}

	private scheduleInMemory(
		pluginId: string,
		interval: string,
		name: string,
		handler: () => void | Promise<void>,
	): () => void {
		const scope = this.getScope(pluginId)
		let stopped = false
		let running = false
		const invoke = () => {
			if (stopped || running) return
			running = true
			Promise.resolve(handler())
				.catch((error: unknown) => {
					this.logger?.error(`Job "${pluginId}:${name}" failed`, { error })
				})
				.finally(() => {
					running = false
				})
		}

		const cronExpr = intervalToCron(interval)
		if (cronExpr || interval.trim().includes(' ')) {
			const job = new Cron(cronExpr ?? interval.trim(), invoke)
			const cleanup = () => {
				if (stopped) return
				stopped = true
				job.stop()
				scope.memoryCleanups.delete(cleanup)
			}
			scope.memoryCleanups.add(cleanup)
			return cleanup
		}

		const ms = parseIntervalMs(interval)
		if (ms === null || ms <= 0) {
			throw new TypeError(`Invalid job interval or cron expression: "${interval}"`)
		}
		const timer = setInterval(invoke, ms)
		timer.unref?.()
		const cleanup = () => {
			if (stopped) return
			stopped = true
			clearInterval(timer)
			scope.memoryCleanups.delete(cleanup)
		}
		scope.memoryCleanups.add(cleanup)
		return cleanup
	}

	forPlugin(pluginId: string): PluginJobs {
		const queueOf = (name: string): string => `${pluginId}.${name}`
		return {
			every: async (interval, name, handler) => {
				const boss = await this.ensureBoss()
				const cronExpr = pgBossCronOf(interval)
				if (boss && cronExpr) {
					const queueName = queueOf(name)
					await this.ensureQueue(boss, queueName)
					this.recordWorker(
						pluginId,
						queueName,
						await boss.work(queueName, async () => {
							await handler()
						}),
					)
					this.getScope(pluginId).scheduledNames.add(queueName)
					await boss.schedule(queueName, cronExpr)
					return
				}
				this.scheduleInMemory(pluginId, interval, name, handler)
			},
			at: async (when, name, handler) => {
				const targetDate = typeof when === 'string' ? new Date(when) : when
				if (Number.isNaN(targetDate.getTime())) {
					throw new TypeError(`Invalid job schedule date: "${String(when)}"`)
				}
				const boss = await this.ensureBoss()
				if (boss) {
					const queueName = queueOf(name)
					await this.ensureQueue(boss, queueName)
					this.recordWorker(
						pluginId,
						queueName,
						await boss.work(queueName, async () => {
							await handler()
						}),
					)
					// `at()` runs on every start; the key makes a re-declared run reuse the job it
					// already made (pending or finished, while pg-boss still keeps it) instead of adding one.
					const singletonKey = targetDate.toISOString()
					const existing = await boss.findJobs(queueName, { key: singletonKey, limit: 1 })
					if (existing.length === 0) {
						await boss.sendAfter(queueName, null, { singletonKey }, targetDate)
					}
					return
				}
				this.scheduleTimeout(pluginId, targetDate.getTime() - Date.now(), () => {
					void Promise.resolve(handler()).catch((error: unknown) => {
						this.logger?.error(`One-shot job "${pluginId}:${name}" failed`, { error })
					})
				})
			},
			enqueue: async (name, payload, options?: PluginJobEnqueueOptions) => {
				const queueName = queueOf(name)
				const boss = await this.ensureBoss()
				if (boss) {
					await this.ensureQueue(boss, queueName)
					const data = payload !== null && typeof payload === 'object' ? payload : { payload }
					const sendOpts =
						options?.retryLimit !== undefined ? { retryLimit: options.retryLimit } : null
					if (options?.startAfter !== undefined) {
						if (options.startAfter instanceof Date) {
							await boss.sendAfter(queueName, data, sendOpts, options.startAfter)
						} else if (typeof options.startAfter === 'number') {
							await boss.sendAfter(
								queueName,
								data,
								sendOpts,
								Math.max(0, Math.ceil(options.startAfter / 1000)),
							)
						} else {
							await boss.sendAfter(queueName, data, sendOpts, options.startAfter)
						}
					} else {
						await boss.send(queueName, data, sendOpts ?? undefined)
					}
					return
				}
				const delay =
					options?.startAfter instanceof Date
						? options.startAfter.getTime() - Date.now()
						: typeof options?.startAfter === 'number'
							? options.startAfter
							: typeof options?.startAfter === 'string'
								? new Date(options.startAfter).getTime() - Date.now()
								: 0
				this.scheduleTimeout(pluginId, delay, () => {
					const fn = this.fallbackHandlers.get(queueName)
					if (!fn) return
					void Promise.resolve(fn(payload)).catch((error: unknown) => {
						this.logger?.error(`Queued job "${queueName}" failed`, { error })
					})
				})
			},
			work: async (name, handler) => {
				const queueName = queueOf(name)
				const boss = await this.ensureBoss()
				if (boss) {
					await this.ensureQueue(boss, queueName)
					const id = await boss.work(queueName, async (jobs) => {
						await jobs.reduce<Promise<void>>(
							(chain, job) =>
								chain.then(async () => {
									const data =
										typeof job.data === 'object' &&
										job.data !== null &&
										'payload' in job.data &&
										Object.keys(job.data).length === 1
											? Reflect.get(job.data, 'payload')
											: job.data
									await handler(data)
									return undefined
								}),
							Promise.resolve(),
						)
					})
					this.recordWorker(pluginId, queueName, id)
					return
				}
				this.fallbackHandlers.set(queueName, handler)
				this.getScope(pluginId).queues.add(queueName)
			},
			memoryEvery: (interval, name, handler) =>
				this.scheduleInMemory(pluginId, interval, name, handler),
		}
	}

	async disposePlugin(pluginId: string): Promise<void> {
		const scope = this.pluginScopes.get(pluginId)
		if (!scope) return
		this.pluginScopes.delete(pluginId)
		for (const cleanup of Array.from(scope.memoryCleanups)) cleanup()
		for (const queueName of scope.queues) this.fallbackHandlers.delete(queueName)
		const boss = this.boss
		if (boss) {
			await Promise.all([
				...[...scope.scheduledNames].map((queueName) => boss.unschedule(queueName).catch(() => {})),
				...[...scope.workerIds].flatMap(([queueName, ids]) =>
					ids.map((id) => boss.offWork(queueName, { id }).catch(() => {})),
				),
			])
		}
	}

	async close(): Promise<void> {
		await Promise.all([...this.pluginScopes.keys()].map((pluginId) => this.disposePlugin(pluginId)))
		if (this.boss) {
			const boss = this.boss
			this.boss = undefined
			this.bossStartPromise = undefined
			await boss.stop({ graceful: false }).catch(() => {})
		}
	}
}

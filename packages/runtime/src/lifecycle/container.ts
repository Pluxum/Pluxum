import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
	getPluginSpec,
	isPluxumPluginClass,
	ServiceUnavailableError,
	type AnyPluginSpec,
	type ConfigSchema,
	type PluginContext,
	type PluginDatabase,
	type PluginLogger,
	type PluxumPluginClass,
	type Services,
} from '@pluxum/sdk'
import pino from 'pino'
import {
	ConfigRevisionConflictError,
	MemoryConfigStore,
	PgConfigStore,
	type ConfigStore,
} from '../config/store.ts'
import type { RuntimeDatabase } from '../db/driver.ts'
import { RuntimeCacheManager } from '../infra/cache.ts'
import { createPluginOutboundHttp } from '../infra/http.ts'
import { RuntimeJobsManager } from '../infra/jobs.ts'
import { RuntimeRatesManager } from '../infra/rates.ts'
import { createPluginRedisView, NOOP_REDIS_MANAGER, type RedisManagerLike } from '../infra/redis.ts'
import type { RuntimeStorageManager } from '../infra/storage.ts'
import type { RuntimeWorkersManager } from '../infra/workers.ts'
import { readPluginManifest, topoSortPlugins, type StaticPluginReview } from '../loader/manifest.ts'
import { runPluginMigrations, type MigrationSource } from '../migrate/runner.ts'
import type { SecretKeyring } from '../secrets/jwe.ts'
import { MemorySecretStore, PgSecretStore, type SecretStore } from '../secrets/store.ts'

export type PluginStatus = 'registered' | 'running' | 'stopped' | 'failed' | 'missing-deps'

export interface RegisteredPluginRecord {
	readonly id: string
	readonly status: PluginStatus
	readonly spec: AnyPluginSpec
	readonly error?: Error
	readonly missingDependencies?: readonly string[]
	readonly manifest?: StaticPluginReview
}

export interface RegisterPluginOptions {
	/** Fixed config that ignores `pluxum.config` (tests and embedded hosts only). */
	readonly config?: unknown
	/**
	 * First-boot config: used and persisted only when `pluxum.config` has no row for the plugin.
	 * Later changes to its source (such as env) never override what is stored.
	 */
	readonly initialConfig?: unknown
	readonly db?: PluginDatabase<Record<string, unknown>>
	readonly migrations?: MigrationSource
	/**
	 * Grants `ctx.rawRedis`, for a built-in whose keys predate per-plugin namespaces (live
	 * sessions under `forum:*`).
	 */
	readonly rawRedisKeys?: boolean
}

export interface UpdateConfigOptions {
	readonly expectedRevision?: number
}

export interface PluxumRuntimeOptions {
	readonly logger?: pino.Logger
	readonly keyring?: SecretKeyring
	readonly db?: RuntimeDatabase
	readonly configStore?: ConfigStore
	readonly secretStore?: SecretStore
	readonly redis?: RedisManagerLike
	readonly cache?: RuntimeCacheManager
	readonly rates?: RuntimeRatesManager
	readonly storage?: RuntimeStorageManager
	readonly jobs?: RuntimeJobsManager
	readonly workers?: RuntimeWorkersManager
}

interface InternalPluginEntry {
	id: string
	ctor: PluxumPluginClass
	spec: AnyPluginSpec
	status: PluginStatus
	rawConfig: unknown
	hasExplicitConfig: boolean
	initialConfig?: unknown
	parsedConfig: unknown
	db?: PluginDatabase<Record<string, unknown>>
	migrations?: MigrationSource
	rawRedisKeys: boolean
	manifest?: StaticPluginReview
	error?: Error
	missingDependencies?: string[]
	instance?: {
		readonly id: string
		readonly ctx: PluginContext<unknown, Record<string, unknown> | undefined>
		setup(): unknown
	}
	disposers: Array<() => void | Promise<void>>
	configListeners: ConfigListener[]
	/** Tail of this plugin's pending config changes. */
	configQueue: Promise<unknown>
	liveConfigRef?: { current: unknown }
}

type ConfigListener = (next: unknown, prev: unknown) => void | Promise<void>

function createPinoPluginLogger(logger: pino.Logger): PluginLogger {
	return {
		debug: (message, context) => logger.debug(context ?? {}, message),
		info: (message, context) => logger.info(context ?? {}, message),
		warn: (message, context) => logger.warn(context ?? {}, message),
		error: (message, context) => logger.error(context ?? {}, message),
		child: (bindings) => createPinoPluginLogger(logger.child(bindings)),
	}
}

function isObjectLike(value: unknown): value is object {
	return (typeof value === 'object' || typeof value === 'function') && value !== null
}

function runSequential<T>(
	items: readonly T[],
	fn: (item: T) => void | Promise<void>,
): Promise<void> {
	return items.reduce<Promise<void>>((chain, item) => chain.then(() => fn(item)), Promise.resolve())
}

/**
 * A `register*` method that returns a disposer has its disposer bound to the calling plugin, so a
 * stopped plugin withdraws what it registered with another one (plan §3). The returned function
 * runs at most once, so callers that also hand it to `ctx.onDispose` stay correct.
 */
function bindRegistration(
	prop: PropertyKey,
	result: unknown,
	onRegister: ((dispose: () => unknown) => void) | undefined,
): unknown {
	if (!onRegister || typeof prop !== 'string' || !prop.startsWith('register')) return result
	if (typeof result !== 'function') return result
	let done = false
	const once = (): unknown => {
		if (done) return undefined
		done = true
		return Reflect.apply(result, undefined, [])
	}
	onRegister(once)
	return once
}

function createServiceProxy(
	serviceName: string,
	getActive: () => unknown,
	onRegister?: (dispose: () => unknown) => void,
): unknown {
	const fnCache = new Map<PropertyKey, (...args: unknown[]) => unknown>()
	const proxyTarget: object = {}

	return new Proxy(proxyTarget, {
		get(_target, prop) {
			const active = getActive()
			if (!isObjectLike(active)) {
				if (prop === 'then') return undefined
				throw new ServiceUnavailableError(serviceName)
			}
			const value: unknown = Reflect.get(active, prop)
			if (typeof value === 'function') {
				const cached = fnCache.get(prop)
				if (cached) return cached
				const bound = (...args: unknown[]): unknown => {
					const current = getActive()
					if (!isObjectLike(current)) {
						throw new ServiceUnavailableError(serviceName)
					}
					const method: unknown = Reflect.get(current, prop)
					if (typeof method !== 'function') {
						throw new ServiceUnavailableError(serviceName)
					}
					return bindRegistration(prop, Reflect.apply(method, current, args), onRegister)
				}
				fnCache.set(prop, bound)
				return bound
			}
			return value
		},
		has(_target, prop) {
			const active = getActive()
			if (!isObjectLike(active)) return false
			return prop in active
		},
		ownKeys() {
			const active = getActive()
			if (!isObjectLike(active)) return []
			return Reflect.ownKeys(active)
		},
	})
}

function toRecord(entry: InternalPluginEntry): RegisteredPluginRecord {
	const { id, status, spec, error, missingDependencies, manifest } = entry
	return { id, status, spec, error, missingDependencies, manifest }
}

async function validatePluginConfig(
	schema: ConfigSchema | undefined,
	raw: unknown,
): Promise<unknown> {
	if (!schema) return raw ?? {}
	const result = await schema['~standard'].validate(raw ?? {})
	if (result.issues) {
		const message = result.issues.map((issue) => issue.message).join('; ')
		throw new TypeError(`Invalid plugin configuration: ${message}`)
	}
	return result.value
}

export class PluxumRuntime {
	private readonly plugins = new Map<string, InternalPluginEntry>()
	private readonly serviceProviders = new Map<string, string>()
	private readonly activeServices = new Map<string, unknown>()
	private readonly rootLogger: pino.Logger
	private readonly db?: RuntimeDatabase
	private readonly configStore: ConfigStore
	private readonly secretStore: SecretStore
	private readonly redisManager: RedisManagerLike
	private readonly cacheManager: RuntimeCacheManager
	private readonly ratesManager: RuntimeRatesManager
	private readonly storageManager?: RuntimeStorageManager
	private readonly jobsManager: RuntimeJobsManager
	private readonly workersManager?: RuntimeWorkersManager
	private epoch = 1

	constructor(options: PluxumRuntimeOptions = {}) {
		this.rootLogger =
			options.logger ?? pino({ level: 'info', serializers: { error: pino.stdSerializers.err } })
		this.db = options.db
		this.configStore =
			options.configStore ?? (this.db ? new PgConfigStore(this.db) : new MemoryConfigStore())
		this.secretStore =
			options.secretStore ??
			(this.db && options.keyring
				? new PgSecretStore(this.db, options.keyring)
				: new MemorySecretStore(options.keyring))
		this.redisManager = options.redis ?? NOOP_REDIS_MANAGER
		this.cacheManager = options.cache ?? new RuntimeCacheManager({ redis: options.redis })
		this.ratesManager = options.rates ?? new RuntimeRatesManager({ redis: options.redis })
		this.storageManager = options.storage
		this.jobsManager =
			options.jobs ??
			new RuntimeJobsManager({
				db: this.db,
				logger: createPinoPluginLogger(this.rootLogger.child({ component: 'jobs' })),
			})
		this.workersManager = options.workers
	}

	getEpoch(): number {
		return this.epoch
	}

	bumpEpoch(): number {
		this.epoch += 1
		return this.epoch
	}

	registerBuiltIn(ctor: PluxumPluginClass, options: RegisterPluginOptions = {}): void {
		if (!isPluxumPluginClass(ctor)) {
			throw new TypeError('Expected a plugin class created with definePlugin(...)')
		}
		const spec = getPluginSpec(ctor)
		if (!spec) throw new TypeError('Missing plugin metadata on class')
		this.registerEntry(ctor, spec, options)
	}

	/**
	 * Reads manifest statically first, then dynamically imports the external plugin module
	 * and registers it. Call `readPluginManifest` for user review before invoking `loadExternal`.
	 */
	async loadExternal(
		pluginDir: string,
		options: RegisterPluginOptions = {},
	): Promise<StaticPluginReview> {
		const review = await readPluginManifest(pluginDir)
		const entryUrl = pathToFileURL(resolve(review.entryPath)).href
		const mod: unknown = await import(entryUrl)
		const candidate =
			typeof mod === 'object' && mod !== null && 'default' in mod
				? Reflect.get(mod, 'default')
				: mod
		if (!isPluxumPluginClass(candidate)) {
			throw new TypeError(
				`External plugin "${review.manifest.name}" entry "${review.entryPath}" must default-export a definePlugin(...) class`,
			)
		}
		const spec = getPluginSpec(candidate)
		if (!spec) throw new TypeError('Missing plugin metadata on external plugin')
		if (spec.id !== review.manifest.pluxum.id) {
			throw new Error(
				`External plugin ID mismatch: package.json declares "${review.manifest.pluxum.id}", module exports "${spec.id}"`,
			)
		}
		const migrations = options.migrations ?? resolve(review.pluginDir, 'migrations')
		this.registerEntry(candidate, spec, { ...options, migrations }, review)
		return review
	}

	private registerEntry(
		ctor: PluxumPluginClass,
		spec: AnyPluginSpec,
		options: RegisterPluginOptions,
		manifest?: StaticPluginReview,
	): void {
		if (this.plugins.has(spec.id)) {
			throw new Error(`Plugin "${spec.id}" is already registered`)
		}
		if (spec.provides) {
			const existingProvider = this.serviceProviders.get(spec.provides)
			if (existingProvider) {
				throw new Error(`Service "${spec.provides}" is already provided by "${existingProvider}"`)
			}
			this.serviceProviders.set(spec.provides, spec.id)
		}
		this.plugins.set(spec.id, {
			id: spec.id,
			ctor,
			spec,
			status: 'registered',
			rawConfig: options.config,
			hasExplicitConfig: options.config !== undefined,
			initialConfig: options.initialConfig,
			parsedConfig: undefined,
			db: options.db,
			migrations: options.migrations,
			rawRedisKeys: options.rawRedisKeys ?? false,
			manifest,
			disposers: [],
			configListeners: [],
			configQueue: Promise.resolve(),
		})
	}

	getState(id: string): RegisteredPluginRecord | undefined {
		const entry = this.plugins.get(id)
		return entry && toRecord(entry)
	}

	list(): readonly RegisteredPluginRecord[] {
		return [...this.plugins.values()].map(toRecord)
	}

	getService<K extends keyof Services>(serviceName: K): Services[K] | undefined
	getService(serviceName: string): unknown
	getService(serviceName: string): unknown {
		return this.activeServices.get(serviceName)
	}

	async startAll(): Promise<void> {
		const descriptors = [...this.plugins.values()].map((entry) => ({
			id: entry.id,
			inject: entry.spec.inject,
			optional: entry.spec.optional,
			provides: entry.spec.provides,
		}))
		const topo = topoSortPlugins(descriptors)

		for (const missing of topo.missingDependencies) {
			const entry = this.plugins.get(missing.pluginId)
			if (entry) {
				entry.status = 'missing-deps'
				entry.missingDependencies = [...missing.missingServices]
				entry.error = new Error(
					`Missing required service(s): ${missing.missingServices.join(', ')}`,
				)
			}
		}

		if (topo.cycles.length > 0) {
			throw new Error(`Plugin dependency cycle detected involving: ${topo.cycles.join(', ')}`)
		}

		await runSequential(topo.order, async (id) => {
			const entry = this.plugins.get(id)
			if (!entry) return
			const missingRunningReq = (entry.spec.inject ?? []).filter((service) => {
				const providerId = this.serviceProviders.get(service)
				return !providerId || this.plugins.get(providerId)?.status !== 'running'
			})
			if (missingRunningReq.length > 0) {
				entry.status = 'missing-deps'
				entry.missingDependencies = missingRunningReq
				entry.error = new Error(`Required provider(s) not running: ${missingRunningReq.join(', ')}`)
				return
			}
			await this.startSingle(entry)
		})
		if (topo.order.length > 0) {
			this.bumpEpoch()
		}
	}

	async start(id: string): Promise<void> {
		const entry = this.requireEntry(id)
		if (entry.status === 'running') return

		const runningOptionalDependents = entry.spec.provides
			? this.collectRunningDependents(id, 'optional')
			: []

		await runSequential(runningOptionalDependents.toReversed(), async (depId) => {
			const dep = this.plugins.get(depId)
			if (dep) await this.stopSingle(dep)
		})

		await this.startSingle(entry)

		if (this.getState(id)?.status === 'running') {
			await runSequential(runningOptionalDependents, async (depId) => {
				const dep = this.plugins.get(depId)
				if (dep && dep.status !== 'running') {
					await this.startSingle(dep)
				}
			})
		}
		this.bumpEpoch()
	}

	async stop(id: string): Promise<void> {
		const entry = this.requireEntry(id)
		if (entry.status !== 'running') return

		const runningDependents = this.collectRunningDependents(id, 'all')
		const optionalToRestart: string[] = []

		await runSequential(runningDependents.toReversed(), async (depId) => {
			const dep = this.plugins.get(depId)
			if (!dep) return
			const usesRequiredFromStoppedChain = (dep.spec.inject ?? []).some((svc) => {
				const providerId = this.serviceProviders.get(svc)
				return (
					providerId === id || (providerId !== undefined && runningDependents.includes(providerId))
				)
			})
			await this.stopSingle(dep)
			if (!usesRequiredFromStoppedChain) {
				optionalToRestart.push(depId)
			}
		})

		await this.stopSingle(entry)

		// Optional-only dependents restart without the stopped service.
		await runSequential(optionalToRestart.toReversed(), async (depId) => {
			const dep = this.plugins.get(depId)
			if (dep) await this.startSingle(dep)
		})
		this.bumpEpoch()
	}

	/**
	 * Marks a plugin as failed (e.g., when a dev-mode migration fails) without crashing the host.
	 * Stops the plugin and cascades to dependents cleanly.
	 */
	async setPluginFailed(id: string, error: Error): Promise<void> {
		const entry = this.requireEntry(id)
		if (entry.status === 'running') {
			await this.stop(id)
		} else {
			this.bumpEpoch()
		}
		entry.status = 'failed'
		entry.error = error
	}

	async reloadModule(id: string, moduleExports: unknown): Promise<void> {
		const candidate =
			typeof moduleExports === 'object' && moduleExports !== null && 'default' in moduleExports
				? Reflect.get(moduleExports, 'default')
				: moduleExports
		if (!isPluxumPluginClass(candidate)) {
			throw new TypeError(
				`Reloaded module for plugin "${id}" must default-export a definePlugin(...) class`,
			)
		}
		await this.reload(id, candidate)
	}

	async reload(id: string, nextCtor?: PluxumPluginClass): Promise<void> {
		const entry = this.requireEntry(id)
		const runningDependents =
			entry.status === 'running' ? this.collectRunningDependents(id, 'all') : []

		await runSequential(runningDependents.toReversed(), async (depId) => {
			const dep = this.plugins.get(depId)
			if (dep) await this.stopSingle(dep)
		})

		if (entry.status === 'running') {
			await this.stopSingle(entry)
		}

		if (nextCtor) {
			if (!isPluxumPluginClass(nextCtor)) {
				throw new TypeError('reload() requires a valid definePlugin(...) class')
			}
			const nextSpec = getPluginSpec(nextCtor)
			if (!nextSpec || nextSpec.id !== id) {
				throw new Error(`Reloaded class ID mismatch for plugin "${id}"`)
			}
			entry.ctor = nextCtor
			entry.spec = nextSpec
		}

		await this.startSingle(entry)

		if (this.getState(id)?.status === 'running') {
			await runSequential(runningDependents, async (depId) => {
				const dep = this.plugins.get(depId)
				if (dep) await this.startSingle(dep)
			})
		}
		this.bumpEpoch()
	}

	/**
	 * Persists first (the revision check is atomic), then applies: `onConfigChange` listeners get the
	 * new value, or without any the plugin hot-restarts. A listener that throws puts the old one back.
	 */
	async updateConfig(id: string, rawConfig: unknown, options?: UpdateConfigOptions): Promise<void> {
		const entry = this.requireEntry(id)
		// One change at a time per plugin, so listeners see changes in the order they were stored.
		const run = entry.configQueue.then(() =>
			this.applyConfig(entry, rawConfig, options?.expectedRevision),
		)
		entry.configQueue = run.catch(() => {})
		return run
	}

	private async applyConfig(
		entry: InternalPluginEntry,
		rawConfig: unknown,
		expectedRevision: number | undefined,
	): Promise<void> {
		const next = await validatePluginConfig(entry.spec.config, rawConfig)
		const { rawConfig: prevRaw, hasExplicitConfig: prevExplicit, parsedConfig: prev } = entry
		const saved = await this.configStore.set(entry.id, next, expectedRevision)
		entry.rawConfig = rawConfig
		entry.hasExplicitConfig = true
		entry.parsedConfig = next
		if (entry.status !== 'running') return

		const live = entry.liveConfigRef
		if (!live || entry.configListeners.length === 0) {
			await this.reload(entry.id)
			return
		}
		live.current = next
		const applied: ConfigListener[] = []
		try {
			await runSequential(entry.configListeners, async (listener) => {
				await listener(next, prev)
				applied.push(listener)
			})
		} catch (error) {
			entry.rawConfig = prevRaw
			entry.hasExplicitConfig = prevExplicit
			entry.parsedConfig = prev
			live.current = prev
			const report = (failure: unknown) =>
				this.rootLogger.error({ plugin: entry.id, error: failure }, 'Config rollback failed')
			// A newer write from elsewhere wins over the rollback.
			await this.configStore.set(entry.id, prev, saved.revision).catch(report)
			await runSequential(applied.toReversed(), async (listener) => {
				try {
					await listener(prev, next)
				} catch (failure) {
					report(failure)
				}
			})
			throw error
		}
	}

	async close(): Promise<void> {
		const runningIds = [...this.plugins.values()]
			.filter((entry) => entry.status === 'running')
			.map((entry) => ({
				id: entry.id,
				inject: entry.spec.inject,
				optional: entry.spec.optional,
				provides: entry.spec.provides,
			}))
		const topo = topoSortPlugins(runningIds)
		const stopOrder = topo.order.toReversed()
		await runSequential(stopOrder, async (id) => {
			const entry = this.plugins.get(id)
			if (entry && entry.status === 'running') {
				await this.stopSingle(entry)
			}
		})
		await runSequential([...this.plugins.values()], async (entry) => {
			if (entry.status === 'running') {
				await this.stopSingle(entry)
			}
		})
		await this.jobsManager.close()
		await this.cacheManager.close()
		await this.workersManager?.close()
	}

	private requireEntry(id: string): InternalPluginEntry {
		const entry = this.plugins.get(id)
		if (!entry) throw new Error(`Unknown plugin "${id}"`)
		return entry
	}

	private collectRunningDependents(rootId: string, mode: 'all' | 'optional'): string[] {
		const affected = new Set<string>()
		let changed = true
		while (changed) {
			changed = false
			for (const entry of this.plugins.values()) {
				if (entry.status !== 'running' || affected.has(entry.id) || entry.id === rootId) continue
				const watchedServices =
					mode === 'optional'
						? (entry.spec.optional ?? [])
						: [...(entry.spec.inject ?? []), ...(entry.spec.optional ?? [])]
				const dependsOnAffected = watchedServices.some((svc) => {
					const providerId = this.serviceProviders.get(svc)
					if (!providerId) return false
					if (providerId === rootId) return true
					if (mode === 'all') return affected.has(providerId)
					return false
				})
				if (dependsOnAffected) {
					affected.add(entry.id)
					changed = true
				}
			}
		}

		const allDescriptors = [...this.plugins.values()].map((entry) => ({
			id: entry.id,
			inject: entry.spec.inject,
			optional: entry.spec.optional,
			provides: entry.spec.provides,
		}))
		return topoSortPlugins(allDescriptors).order.filter((id) => affected.has(id))
	}

	private buildContext(
		entry: InternalPluginEntry,
		liveConfigRef: { current: unknown },
		resolvedDb: PluginDatabase<Record<string, unknown>> | undefined,
	): PluginContext<unknown, Record<string, unknown> | undefined> {
		const pluginLogger = createPinoPluginLogger(this.rootLogger.child({ plugin: entry.id }))
		const pluginId = entry.id
		const secretStore = this.secretStore

		return {
			pluginId,
			log: pluginLogger,
			get config() {
				return liveConfigRef.current
			},
			onConfigChange(listener) {
				entry.configListeners.push(listener)
				return () => {
					const idx = entry.configListeners.indexOf(listener)
					if (idx !== -1) entry.configListeners.splice(idx, 1)
				}
			},
			secrets: {
				get(key) {
					return secretStore.get(pluginId, key)
				},
				set(key, plaintext) {
					return secretStore.set(pluginId, key, plaintext)
				},
				delete(key) {
					return secretStore.delete(pluginId, key)
				},
			},
			db: resolvedDb,
			jobs: this.jobsManager.forPlugin(pluginId),
			cache: this.cacheManager.forPlugin(pluginId),
			rates: this.ratesManager.forPlugin(pluginId),
			storage: this.storageManager
				? this.storageManager.forPlugin(pluginId)
				: {
						async put() {
							throw new Error('ctx.storage is not configured on this runtime')
						},
						async get() {
							return null
						},
						async delete() {},
						async exists() {
							return false
						},
					},
			workers: this.workersManager
				? this.workersManager.forPlugin(pluginId)
				: {
						async run() {
							throw new Error('ctx.workers is not configured on this runtime')
						},
					},
			http: createPluginOutboundHttp(
				pluginId,
				entry.manifest?.manifest.pluxum.capabilities?.network,
				pluginLogger,
			),
			redis: createPluginRedisView(this.redisManager, `pluxum:plugin:${pluginId}:`),
			rawRedis: entry.rawRedisKeys ? createPluginRedisView(this.redisManager, '') : undefined,
			onDispose(fn) {
				entry.disposers.push(fn)
			},
		}
	}

	private async startSingle(entry: InternalPluginEntry): Promise<void> {
		entry.error = undefined
		entry.missingDependencies = undefined
		entry.disposers = []
		entry.configListeners = []

		try {
			const missingReq = (entry.spec.inject ?? []).filter((service) => {
				return !this.activeServices.has(service)
			})
			if (missingReq.length > 0) {
				entry.status = 'missing-deps'
				entry.missingDependencies = missingReq
				entry.error = new Error(`Missing required service(s): ${missingReq.join(', ')}`)
				return
			}

			if (entry.migrations && this.db) {
				await runPluginMigrations(this.db, entry.id, entry.migrations, (message) =>
					this.rootLogger.warn({ plugin: entry.id }, message),
				)
			}

			let sourceConfig = entry.rawConfig
			let seedPending = false
			if (!entry.hasExplicitConfig) {
				const persisted = await this.configStore.get(entry.id)
				if (persisted !== null) {
					sourceConfig = persisted.value
				} else {
					sourceConfig = entry.initialConfig
					seedPending = entry.initialConfig !== undefined
				}
				entry.rawConfig = sourceConfig
			}

			const parsedConfig = await validatePluginConfig(entry.spec.config, sourceConfig)
			if (seedPending) {
				await this.configStore.set(entry.id, parsedConfig, 0).catch((error: unknown) => {
					// Another process seeded it first; its row wins on the next start.
					if (!(error instanceof ConfigRevisionConflictError)) throw error
				})
				entry.initialConfig = undefined
			}
			entry.parsedConfig = parsedConfig
			const liveConfigRef = { current: parsedConfig }
			entry.liveConfigRef = liveConfigRef

			const resolvedDb =
				entry.db ??
				(this.db && entry.spec.database ? this.db.drizzle(entry.spec.database) : undefined)

			// Each consumer gets its own proxies so its registrations are withdrawn when it stops.
			const onRegister = (dispose: () => unknown): void => {
				entry.disposers.push(async () => {
					await dispose()
				})
			}
			const consumerProxy = (name: string): unknown =>
				createServiceProxy(name, () => this.activeServices.get(name), onRegister)
			const services: Record<string, unknown> = {}
			for (const name of entry.spec.inject ?? []) {
				services[name] = consumerProxy(name)
			}
			for (const name of entry.spec.optional ?? []) {
				if (this.activeServices.has(name)) {
					services[name] = consumerProxy(name)
				}
			}

			const ctx = this.buildContext(entry, liveConfigRef, resolvedDb)
			const instance = new entry.ctor(ctx, services)
			entry.instance = instance

			const provided = await instance.setup()
			if (entry.spec.provides) {
				this.activeServices.set(entry.spec.provides, provided)
			}
			entry.status = 'running'
		} catch (error) {
			entry.status = 'failed'
			entry.error = error instanceof Error ? error : new Error(String(error))
			this.rootLogger.error({ plugin: entry.id, error: entry.error }, 'Plugin failed to start')
			await this.runDisposers(entry)
			await this.jobsManager.disposePlugin(entry.id)
			this.secretStore.clearPluginCache(entry.id)
			if (entry.spec.provides) {
				this.activeServices.delete(entry.spec.provides)
			}
			entry.instance = undefined
		}
	}

	private async stopSingle(entry: InternalPluginEntry): Promise<void> {
		if (entry.spec.provides) {
			this.activeServices.delete(entry.spec.provides)
		}
		await this.runDisposers(entry)
		await this.jobsManager.disposePlugin(entry.id)
		this.secretStore.clearPluginCache(entry.id)
		entry.configListeners = []
		entry.liveConfigRef = undefined
		entry.instance = undefined
		entry.status = 'stopped'
	}

	private async runDisposers(entry: InternalPluginEntry): Promise<void> {
		const disposers = entry.disposers.toReversed()
		entry.disposers = []
		await runSequential(disposers, async (fn) => {
			try {
				await fn()
			} catch (error) {
				this.rootLogger.error({ plugin: entry.id, error }, 'Plugin onDispose failed')
			}
		})
	}
}

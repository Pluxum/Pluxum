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
} from '@pluxum/sdk'
import pino from 'pino'
import { readPluginManifest, topoSortPlugins, type StaticPluginReview } from '../loader/manifest.ts'
import { decryptSecret, encryptSecret, type SecretKeyring } from '../secrets/jwe.ts'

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
	readonly config?: unknown
	readonly db?: PluginDatabase<Record<string, unknown>>
}

export interface PluxumRuntimeOptions {
	readonly logger?: pino.Logger
	readonly keyring?: SecretKeyring
}

interface InternalPluginEntry {
	id: string
	ctor: PluxumPluginClass
	spec: AnyPluginSpec
	status: PluginStatus
	rawConfig: unknown
	parsedConfig: unknown
	db?: PluginDatabase<Record<string, unknown>>
	manifest?: StaticPluginReview
	error?: Error
	missingDependencies?: string[]
	instance?: {
		readonly id: string
		readonly ctx: PluginContext<unknown, Record<string, unknown> | undefined>
		setup(): unknown
	}
	disposers: Array<() => void | Promise<void>>
	configListeners: Array<(next: unknown, prev: unknown) => void | Promise<void>>
	providedValue?: unknown
	liveConfigRef?: { current: unknown }
}

function createPinoPluginLogger(logger: pino.Logger): PluginLogger {
	return {
		debug(message, context) {
			if (context) logger.debug(context, message)
			else logger.debug(message)
		},
		info(message, context) {
			if (context) logger.info(context, message)
			else logger.info(message)
		},
		warn(message, context) {
			if (context) logger.warn(context, message)
			else logger.warn(message)
		},
		error(message, context) {
			if (context) logger.error(context, message)
			else logger.error(message)
		},
		child(bindings) {
			return createPinoPluginLogger(logger.child(bindings))
		},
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

function createServiceProxy(serviceName: string, getActive: () => unknown): unknown {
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
					return Reflect.apply(method, current, args)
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
	private readonly serviceProxies = new Map<string, unknown>()
	private readonly activeServices = new Map<string, unknown>()
	private readonly secretStore = new Map<string, string>()
	private readonly rootLogger: pino.Logger
	private readonly keyring?: SecretKeyring
	private epoch = 1

	constructor(options: PluxumRuntimeOptions = {}) {
		this.rootLogger = options.logger ?? pino({ level: 'silent' })
		this.keyring = options.keyring
	}

	getEpoch(): number {
		return this.epoch
	}

	bumpEpoch(): number {
		this.epoch += 1
		return this.epoch
	}

	/** Pure static preview of an unpacked external plugin directory (never imports JS). */
	async previewExternal(pluginDir: string): Promise<StaticPluginReview> {
		return readPluginManifest(pluginDir)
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
	 * and registers it. Call `previewExternal` for user review before invoking `loadExternal`.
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
		this.registerEntry(candidate, spec, options, review)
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
			parsedConfig: undefined,
			db: options.db,
			manifest,
			disposers: [],
			configListeners: [],
		})
	}

	getState(id: string): RegisteredPluginRecord | undefined {
		const entry = this.plugins.get(id)
		if (!entry) return undefined
		return {
			id: entry.id,
			status: entry.status,
			spec: entry.spec,
			error: entry.error,
			missingDependencies: entry.missingDependencies,
			manifest: entry.manifest,
		}
	}

	list(): readonly RegisteredPluginRecord[] {
		return [...this.plugins.values()].map((entry) => ({
			id: entry.id,
			status: entry.status,
			spec: entry.spec,
			error: entry.error,
			missingDependencies: entry.missingDependencies,
			manifest: entry.manifest,
		}))
	}

	getService(serviceName: string): unknown {
		return this.activeServices.get(serviceName)
	}

	private getOrCreateServiceProxy(serviceName: string): unknown {
		let proxy = this.serviceProxies.get(serviceName)
		if (!proxy) {
			proxy = createServiceProxy(serviceName, () => this.activeServices.get(serviceName))
			this.serviceProxies.set(serviceName, proxy)
		}
		return proxy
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

	async updateConfig(id: string, rawConfig: unknown): Promise<void> {
		const entry = this.requireEntry(id)
		const nextParsed = await validatePluginConfig(entry.spec.config, rawConfig)
		const prevParsed = entry.parsedConfig
		entry.rawConfig = rawConfig
		entry.parsedConfig = nextParsed

		if (entry.status !== 'running') return

		if (entry.configListeners.length > 0 && entry.liveConfigRef) {
			entry.liveConfigRef.current = nextParsed
			await runSequential(entry.configListeners, (listener) => listener(nextParsed, prevParsed))
			return
		}

		// No onChange listener registered: automatically hot-restart this plugin and dependents.
		await this.reload(id)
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
	): PluginContext<unknown, Record<string, unknown> | undefined> {
		const pluginLogger = createPinoPluginLogger(this.rootLogger.child({ plugin: entry.id }))
		const secretsKey = (key: string): string => `${entry.id}:${key}`
		const keyring = this.keyring
		const secretStore = this.secretStore

		return {
			pluginId: entry.id,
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
				async get(key) {
					const stored = secretStore.get(secretsKey(key))
					if (stored === undefined) return null
					if (!keyring) return stored
					return decryptSecret(keyring, { pluginId: entry.id, secretKey: key }, stored)
				},
				async set(key, plaintext) {
					if (!keyring) {
						secretStore.set(secretsKey(key), plaintext)
						return
					}
					const current = keyring.keys[keyring.currentKid]
					if (!current) throw new Error(`Unknown keyring kid "${keyring.currentKid}"`)
					const jwe = await encryptSecret(
						current.publicJwk,
						current.kid,
						{ pluginId: entry.id, secretKey: key },
						plaintext,
					)
					secretStore.set(secretsKey(key), jwe)
				},
				async delete(key) {
					secretStore.delete(secretsKey(key))
				},
			},
			db: entry.db,
			jobs: {
				async every() {
					throw new Error('ctx.jobs.every requires pg-boss (configured in P1)')
				},
				async at() {
					throw new Error('ctx.jobs.at requires pg-boss (configured in P1)')
				},
				async enqueue() {
					throw new Error('ctx.jobs.enqueue requires pg-boss (configured in P1)')
				},
				memoryEvery() {
					throw new Error('ctx.jobs.memoryEvery requires croner (configured in P1)')
				},
			},
			cache: {
				async get() {
					return undefined
				},
				async set() {},
				async delete() {},
				async clear() {},
			},
			rates: {
				async consume() {
					return { allowed: true, remaining: 1, resetAt: Date.now() }
				},
			},
			storage: {
				async put() {
					throw new Error('ctx.storage is configured in P1')
				},
				async get() {
					return null
				},
				async delete() {},
				async exists() {
					return false
				},
			},
			workers: {
				async run() {
					throw new Error('ctx.workers is configured in P1')
				},
			},
			http: {
				fetch(url, init) {
					return fetch(url, init)
				},
			},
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

			const parsedConfig = await validatePluginConfig(entry.spec.config, entry.rawConfig)
			entry.parsedConfig = parsedConfig
			const liveConfigRef = { current: parsedConfig }
			entry.liveConfigRef = liveConfigRef

			const services: Record<string, unknown> = {}
			for (const name of entry.spec.inject ?? []) {
				services[name] = this.getOrCreateServiceProxy(name)
			}
			for (const name of entry.spec.optional ?? []) {
				if (this.activeServices.has(name)) {
					services[name] = this.getOrCreateServiceProxy(name)
				}
			}

			const ctx = this.buildContext(entry, liveConfigRef)
			const instance = new entry.ctor(ctx, services)
			entry.instance = instance

			const provided = await instance.setup()
			if (entry.spec.provides) {
				entry.providedValue = provided
				this.activeServices.set(entry.spec.provides, provided)
			}
			entry.status = 'running'
		} catch (error) {
			entry.status = 'failed'
			entry.error = error instanceof Error ? error : new Error(String(error))
			await this.runDisposers(entry)
			if (entry.spec.provides) {
				this.activeServices.delete(entry.spec.provides)
			}
			entry.instance = undefined
			entry.providedValue = undefined
		}
	}

	private async stopSingle(entry: InternalPluginEntry): Promise<void> {
		if (entry.spec.provides) {
			this.activeServices.delete(entry.spec.provides)
		}
		await this.runDisposers(entry)
		entry.configListeners = []
		entry.liveConfigRef = undefined
		entry.providedValue = undefined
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

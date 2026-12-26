import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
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
	type DisableRefusal,
} from '@pluxum/sdk'
import type pino from 'pino'
import { z } from 'zod'
import {
	MemoryAuditLogStore,
	PgAuditLogStore,
	type AuditLogEntry,
	type AuditLogStore,
	type RecordAuditLogInput,
} from '../audit/store.ts'
import {
	ConfigRevisionConflictError,
	MemoryConfigStore,
	PgConfigStore,
	type ConfigStore,
} from '../config/store.ts'
import { ensureRuntimeSystemSchema, type RuntimeDatabase } from '../db/driver.ts'
import { RuntimeCacheManager } from '../infra/cache.ts'
import { createPluginOutboundHttp } from '../infra/http.ts'
import { RuntimeJobsManager } from '../infra/jobs.ts'
import { RuntimeRatesManager } from '../infra/rates.ts'
import { createPluginRedisView, NOOP_REDIS_MANAGER, type RedisManagerLike } from '../infra/redis.ts'
import type { RuntimeStorageManager } from '../infra/storage.ts'
import type { RuntimeWorkersManager } from '../infra/workers.ts'
import {
	MemoryPluginRegistryStore,
	PgPluginRegistryStore,
	type PluginRegistryStore,
} from '../installer/registry-store.ts'
import { SudoManager } from '../installer/sudo.ts'
import { runSequential } from '../internal.ts'
import { readPluginManifest, topoSortPlugins, type StaticPluginReview } from '../loader/manifest.ts'
import { isSafeModeEnabled } from '../loader/safe-mode.ts'
import { readPluginWebBundle, type PluginWebBundle } from '../loader/web-bundle.ts'
import { createRuntimeLogger } from '../observability/logger.ts'
import {
	listAppliedMigrations,
	runPluginMigrations,
	type MigrationScript,
	type MigrationSource,
} from '../migrate/runner.ts'
import { EventLoopMonitor, PluginMetricsRegistry } from '../observability/metrics.ts'
import type { SecretKeyPair, SecretKeyring } from '../secrets/jwe.ts'
import { MemorySecretStore, PgSecretStore, type SecretStore } from '../secrets/store.ts'
import runtimePackage from '../../package.json' with { type: 'json' }

const DEFAULT_RUNTIME_VERSION = runtimePackage.version || '0.0.0'

export type PluginSource = 'builtin' | 'external'
export type PluginStatus = 'registered' | 'running' | 'stopped' | 'failed' | 'missing-deps'

export const RESTART_SUGGESTED_RELOAD_THRESHOLD = 10

export interface InfrastructureComponentStatus {
	readonly available: boolean
	readonly status: 'ready' | 'fallback' | 'unconfigured'
	readonly detail?: string
}

export interface InfrastructureStatus {
	readonly db: InfrastructureComponentStatus
	readonly redis: InfrastructureComponentStatus
	readonly cache: InfrastructureComponentStatus
	readonly storage: InfrastructureComponentStatus
	readonly jobs: InfrastructureComponentStatus
	readonly workers: InfrastructureComponentStatus
}

export interface PluginConfigSnapshot {
	readonly value: unknown
	readonly revision: number
	readonly schema?: Record<string, unknown>
}

export interface RegisteredPluginRecord {
	readonly id: string
	readonly status: PluginStatus
	readonly source: PluginSource
	readonly enabled: boolean
	readonly version?: string
	readonly spec: AnyPluginSpec
	readonly error?: Error
	readonly missingDependencies?: readonly string[]
	readonly manifest?: StaticPluginReview
}

export interface RegisterPluginOptions {
	/** Origin of the plugin; defaults to `'builtin'` for `registerBuiltIn` and `'external'` for `loadExternal`. */
	readonly source?: PluginSource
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

export interface SecretPublicKey {
	readonly kid: string
	readonly publicJwk: SecretKeyPair['publicJwk']
}

/** A stored config passed validation, but the plugin did not come back up with it; the previous config was restored. */
export class ConfigApplyError extends Error {
	readonly pluginId: string

	constructor(pluginId: string, message: string, options?: { cause?: unknown }) {
		super(message, options)
		this.name = 'ConfigApplyError'
		this.pluginId = pluginId
	}
}

/** An installed plugin did not come up. Nothing of it stays registered. */
export class PluginActivationError extends Error {
	readonly pluginId: string

	constructor(pluginId: string, message: string, options?: { cause?: unknown }) {
		super(message, options)
		this.name = 'PluginActivationError'
		this.pluginId = pluginId
	}
}

/** An external plugin taken out by `suspendExternal`, to be put back or replaced. */
export interface SuspendedExternalPlugin {
	readonly id: string
	readonly wasRunning: boolean
	/** Plugins stopped along with it, in start order. */
	readonly dependents: readonly string[]
}

/** The frontend of a running external plugin. */
export interface PluginWebFrontend {
	readonly id: string
	readonly bundle: PluginWebBundle
	/** The evaluated server build; what it exports is for the web host to check. */
	readonly module: unknown
}

/** A secret as an admin submits it: plaintext, or a JWE made to the keyring's public key. */
export type SecretInput =
	| { readonly kind: 'plain'; readonly value: string }
	| { readonly kind: 'jwe'; readonly jwe: string; readonly kid: string }

/** `null` deletes the secret. */
type SecretChange = readonly [key: string, input: SecretInput | null]

export interface UpdateConfigOptions {
	readonly expectedRevision?: number
	readonly actorId?: string | null
	/** Secrets to store before the config is applied. */
	readonly secrets?: ReadonlyArray<readonly [key: string, input: SecretInput]>
}

/** A secret could not be stored; the config and the other secrets are as they were. */
export class SecretWriteError extends Error {
	readonly key: string

	constructor(key: string, cause: unknown) {
		super(
			`Secret "${key}" was not saved: ${cause instanceof Error ? cause.message : String(cause)}`,
			{
				cause,
			},
		)
		this.name = 'SecretWriteError'
		this.key = key
	}
}

/** The field saying where a secret is sent changed, so the secret has to be entered again. */
export class SecretReentryRequiredError extends Error {
	readonly field: string
	readonly secret: string

	constructor(field: string, secret: string) {
		super(`Changing "${field}" needs the secret "${secret}" to be entered again`)
		this.name = 'SecretReentryRequiredError'
		this.field = field
		this.secret = secret
	}
}

export interface PluxumRuntimeOptions {
	readonly logger?: pino.Logger
	readonly keyring?: SecretKeyring
	readonly db?: RuntimeDatabase
	readonly configStore?: ConfigStore
	readonly secretStore?: SecretStore
	readonly auditStore?: AuditLogStore
	/** Persists admin enable/disable state across restarts. Defaults to `pluxum.plugins` with `db`, else memory. */
	readonly registryStore?: PluginRegistryStore
	readonly safeMode?: boolean
	readonly metrics?: PluginMetricsRegistry
	readonly eventLoop?: EventLoopMonitor
	readonly sudo?: SudoManager
	readonly version?: string
	readonly redis?: RedisManagerLike
	readonly cache?: RuntimeCacheManager
	readonly rates?: RuntimeRatesManager
	readonly storage?: RuntimeStorageManager
	readonly jobs?: RuntimeJobsManager
	readonly workers?: RuntimeWorkersManager
	/**
	 * Imports the server build of an external plugin's frontend and throws when it is not usable.
	 * Defaults to Node's `import()`; the web host passes its own so both share one module graph.
	 */
	readonly importWebModule?: (url: string) => Promise<unknown>
}

interface InternalPluginEntry {
	id: string
	ctor: PluxumPluginClass
	spec: AnyPluginSpec
	source: PluginSource
	enabled: boolean
	version?: string
	status: PluginStatus
	rawConfig: unknown
	hasExplicitConfig: boolean
	initialConfig?: unknown
	parsedConfig: unknown
	db?: PluginDatabase<Record<string, unknown>>
	migrations?: MigrationSource
	rawRedisKeys: boolean
	manifest?: StaticPluginReview
	web?: PluginWebFrontend
	error?: Error
	missingDependencies?: string[]
	disposers: Array<() => void | Promise<void>>
	configListeners: ConfigListener[]
	disableGuards: DisableGuard[]
	liveConfigRef?: { current: unknown }
}

type ConfigListener = (next: unknown, prev: unknown) => void | Promise<void>
type DisableGuard = () => DisableRefusal | null | Promise<DisableRefusal | null>

function requirePluginClass(
	value: unknown,
	errorMessage: string,
): { readonly ctor: PluxumPluginClass; readonly spec: AnyPluginSpec } {
	if (!isPluxumPluginClass(value)) throw new TypeError(errorMessage)
	const spec = getPluginSpec(value)
	if (!spec) throw new TypeError(errorMessage)
	return { ctor: value, spec }
}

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

function unwrapDefaultExport(mod: unknown): unknown {
	return typeof mod === 'object' && mod !== null && 'default' in mod
		? Reflect.get(mod, 'default')
		: mod
}

const UNCONFIGURED_STORAGE = {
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
}

const UNCONFIGURED_WORKERS = {
	async run(): Promise<never> {
		throw new Error('ctx.workers is not configured on this runtime')
	},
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
	const { id, status, source, enabled, version, spec, error, missingDependencies, manifest } = entry
	return { id, status, source, enabled, version, spec, error, missingDependencies, manifest }
}

function toPlainRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? Object.fromEntries(Object.entries(value))
		: undefined
}

function toJsonSchemaSafe(schema: ConfigSchema | undefined): Record<string, unknown> | undefined {
	if (!schema) return undefined
	try {
		// Standard JSON Schema first: works across realms and for Valibot/ArkType/etc.
		const standard: unknown = Reflect.get(schema, '~standard')
		const converter: unknown = isObjectLike(standard)
			? Reflect.get(standard, 'jsonSchema')
			: undefined
		const input: unknown = isObjectLike(converter) ? Reflect.get(converter, 'input') : undefined
		if (typeof input === 'function') {
			const fromStandard = toPlainRecord(
				Reflect.apply(input, converter, [{ target: 'draft-2020-12' }]),
			)
			if (fromStandard) return fromStandard
		}
	} catch {
		// Fall through to the Zod converter.
	}
	try {
		if (schema instanceof z.ZodType) {
			const jsonSchema = z.toJSONSchema(schema)
			return typeof jsonSchema === 'object' && jsonSchema !== null
				? Object.fromEntries(Object.entries(jsonSchema))
				: undefined
		}
		return undefined
	} catch {
		return undefined
	}
}

interface SecretTarget {
	readonly path: readonly string[]
	readonly secret: string
}

/** The fields of a config schema that declare `'x-ui': { secretTarget }`. */
function secretTargetsOf(schema: unknown, path: readonly string[] = []): SecretTarget[] {
	const node = toPlainRecord(schema)
	if (!node) return []
	const secret = toPlainRecord(node['x-ui'])?.secretTarget
	const branches = [node.anyOf, node.oneOf, node.allOf].flatMap((list) =>
		Array.isArray(list) ? list : [],
	)
	return [
		...(typeof secret === 'string' ? [{ path, secret }] : []),
		...Object.entries(toPlainRecord(node.properties) ?? {}).flatMap(([name, child]) =>
			secretTargetsOf(child, [...path, name]),
		),
		...branches.flatMap((branch) => secretTargetsOf(branch, path)),
	]
}

/** The paths of the fields that say `sudo` or `secretTarget`; `[]` is the whole config. */
function sudoPathsOf(schema: unknown, path: readonly string[] = []): (readonly string[])[] {
	const node = toPlainRecord(schema)
	if (!node) return []
	const hints = toPlainRecord(node['x-ui'])
	if (hints?.sudo === true || typeof hints?.secretTarget === 'string') return [path]
	// A list or a map is compared as a whole.
	if ([node.items, node.additionalProperties].some((each) => sudoPathsOf(each).length > 0)) {
		return [path]
	}
	const branches = [node.anyOf, node.oneOf, node.allOf].flatMap((list) =>
		Array.isArray(list) ? list : [],
	)
	return [
		...Object.entries(toPlainRecord(node.properties) ?? {}).flatMap(([name, child]) =>
			sudoPathsOf(child, [...path, name]),
		),
		...branches.flatMap((branch) => sudoPathsOf(branch, path)),
	]
}

function valueAt(value: unknown, path: readonly string[]): unknown {
	return path.reduce<unknown>((current, name) => toPlainRecord(current)?.[name], value)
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
	private readonly suspendedEntries = new WeakMap<SuspendedExternalPlugin, InternalPluginEntry>()
	private readonly rootLogger: pino.Logger
	private readonly db?: RuntimeDatabase
	private readonly configStore: ConfigStore
	private readonly secretStore: SecretStore
	private readonly auditStore: AuditLogStore
	private readonly registryStore: PluginRegistryStore
	private readonly keyring?: SecretKeyring
	private readonly safeMode: boolean
	private readonly metrics: PluginMetricsRegistry
	private readonly eventLoop: EventLoopMonitor
	private readonly sudo: SudoManager
	private readonly version: string
	private readonly redisManager: RedisManagerLike
	private readonly cacheManager: RuntimeCacheManager
	private readonly ratesManager: RuntimeRatesManager
	private readonly storageManager?: RuntimeStorageManager
	private readonly jobsManager: RuntimeJobsManager
	private readonly workersManager?: RuntimeWorkersManager
	private readonly importWebModule: (url: string) => Promise<unknown>
	/** Frontend directories by mount ID. Replaced versions stay, for pages opened before the change. */
	private readonly webDirs = new Map<string, string>()
	private epoch = 1
	private reloadCount = 0
	/** Tail of the pending lifecycle changes: enabling, config and installs run one at a time. */
	private lifecycle: Promise<unknown> = Promise.resolve()

	constructor(options: PluxumRuntimeOptions = {}) {
		this.rootLogger = options.logger ?? createRuntimeLogger()
		this.db = options.db
		this.configStore =
			options.configStore ?? (this.db ? new PgConfigStore(this.db) : new MemoryConfigStore())
		this.secretStore =
			options.secretStore ??
			(this.db && options.keyring
				? new PgSecretStore(this.db, options.keyring)
				: new MemorySecretStore(options.keyring))
		this.auditStore =
			options.auditStore ?? (this.db ? new PgAuditLogStore(this.db) : new MemoryAuditLogStore())
		this.registryStore =
			options.registryStore ??
			(this.db ? new PgPluginRegistryStore(this.db) : new MemoryPluginRegistryStore())
		this.keyring = options.keyring
		this.safeMode = options.safeMode ?? isSafeModeEnabled()
		this.metrics = options.metrics ?? new PluginMetricsRegistry()
		this.eventLoop = options.eventLoop ?? new EventLoopMonitor()
		this.sudo = options.sudo ?? new SudoManager()
		this.version =
			options.version ?? (process.env.PLUXUM_VERSION?.trim() || DEFAULT_RUNTIME_VERSION)
		this.redisManager = options.redis ?? NOOP_REDIS_MANAGER
		this.cacheManager =
			options.cache ?? new RuntimeCacheManager({ redis: options.redis, logger: this.rootLogger })
		this.ratesManager =
			options.rates ?? new RuntimeRatesManager({ redis: options.redis, logger: this.rootLogger })
		this.storageManager = options.storage
		this.jobsManager =
			options.jobs ??
			new RuntimeJobsManager({
				db: this.db,
				logger: createPinoPluginLogger(this.rootLogger.child({ component: 'jobs' })),
			})
		this.workersManager = options.workers
		this.importWebModule = options.importWebModule ?? ((url) => import(url))
	}

	getEpoch(): number {
		return this.epoch
	}

	bumpEpoch(): number {
		this.epoch += 1
		return this.epoch
	}

	getAuditStore(): AuditLogStore {
		return this.auditStore
	}

	recordAudit(input: RecordAuditLogInput): Promise<AuditLogEntry> {
		return this.auditStore.record(input)
	}

	getConfigStore(): ConfigStore {
		return this.configStore
	}

	getRegistryStore(): PluginRegistryStore {
		return this.registryStore
	}

	getLogger(): pino.Logger {
		return this.rootLogger
	}

	getMetrics(): PluginMetricsRegistry {
		return this.metrics
	}

	/** Records one timed operation (e.g. `ops.<action>`) so `slowPlugins()` reflects it. */
	recordOperation(
		pluginId: string,
		kind: string,
		name: string,
		durationMs: number,
		error?: unknown,
	): void {
		this.metrics.record(pluginId, kind, name, durationMs, error)
	}

	getEventLoop(): EventLoopMonitor {
		return this.eventLoop
	}

	getSudo(): SudoManager {
		return this.sudo
	}

	isSafeMode(): boolean {
		return this.safeMode
	}

	getVersion(): string {
		return this.version
	}

	getReloadCount(): number {
		return this.reloadCount
	}

	isRestartSuggested(): boolean {
		return this.reloadCount >= RESTART_SUGGESTED_RELOAD_THRESHOLD
	}

	getInfrastructureStatus(): InfrastructureStatus {
		let redisStatus: InfrastructureComponentStatus = {
			available: false,
			status: 'unconfigured',
		}
		let cacheUsesRedis = false
		try {
			if (this.redisManager.available) {
				const count = this.redisManager.connectionIds().length
				redisStatus = {
					available: true,
					status: 'ready',
					detail: `${count} connection(s)`,
				}
				cacheUsesRedis = this.redisManager.getClient('cache')?.isOpen === true
			}
		} catch {
			redisStatus = { available: false, status: 'unconfigured' }
		}

		const dbStatus: InfrastructureComponentStatus = this.db
			? { available: true, status: 'ready', detail: this.db.kind }
			: { available: false, status: 'unconfigured' }

		const cacheStatus: InfrastructureComponentStatus = cacheUsesRedis
			? { available: true, status: 'ready', detail: 'redis' }
			: { available: true, status: 'fallback', detail: 'memory' }

		const storageStatus: InfrastructureComponentStatus = this.storageManager
			? { available: true, status: 'ready', detail: 'configured' }
			: { available: false, status: 'unconfigured' }

		const jobsStatus: InfrastructureComponentStatus =
			this.db?.kind === 'pg'
				? { available: true, status: 'ready', detail: 'pg-boss' }
				: { available: true, status: 'fallback', detail: 'memory' }

		const workersStatus: InfrastructureComponentStatus = this.workersManager
			? { available: true, status: 'ready', detail: 'tinypool' }
			: { available: false, status: 'unconfigured' }

		return {
			db: dbStatus,
			redis: redisStatus,
			cache: cacheStatus,
			storage: storageStatus,
			jobs: jobsStatus,
			workers: workersStatus,
		}
	}

	async getConfigSnapshot(id: string): Promise<PluginConfigSnapshot> {
		const entry = this.requireEntry(id)
		const stored = await this.configStore.get(id)
		const value = stored !== null ? stored.value : (entry.parsedConfig ?? entry.rawConfig ?? {})
		const revision = stored !== null ? stored.revision : 0
		const schema = toJsonSchemaSafe(entry.spec.config)
		return { value, revision, schema }
	}

	async listSecretKeys(id: string): Promise<string[]> {
		this.requireEntry(id)
		return this.secretStore.listKeys ? await this.secretStore.listKeys(id) : []
	}

	async setSecret(
		id: string,
		key: string,
		plaintext: string,
		actorId?: string | null,
	): Promise<void> {
		await this.changeSecret(id, [key, { kind: 'plain', value: plaintext }], actorId)
	}

	/** The current public key admins encrypt secrets to client-side (compact JWE), if a keyring is configured. */
	getSecretPublicKey(): SecretPublicKey | undefined {
		if (!this.keyring) return undefined
		const entry = this.keyring.keys[this.keyring.currentKid]
		if (!entry) return undefined
		return { kid: this.keyring.currentKid, publicJwk: entry.publicJwk }
	}

	/** Stores a secret that was already encrypted client-side to the keyring's public key. */
	async setSecretEncrypted(
		id: string,
		key: string,
		jwe: string,
		kid: string,
		actorId?: string | null,
	): Promise<void> {
		await this.changeSecret(id, [key, { kind: 'jwe', jwe, kid }], actorId)
	}

	async deleteSecret(id: string, key: string, actorId?: string | null): Promise<void> {
		await this.changeSecret(id, [key, null], actorId)
	}

	private async changeSecret(
		id: string,
		change: SecretChange,
		actorId: string | null | undefined,
	): Promise<void> {
		const entry = this.requireEntry(id)
		try {
			await this.serialize(() => this.applyChange(entry, undefined, [change], { actorId }))
		} catch (error) {
			throw error instanceof SecretWriteError ? error.cause : error
		}
	}

	private serialize<T>(run: () => Promise<T>): Promise<T> {
		const result = this.lifecycle.then(run)
		this.lifecycle = result.catch(() => {})
		return result
	}

	async enablePlugin(id: string, actorId?: string | null): Promise<RegisteredPluginRecord> {
		return this.serialize(async () => {
			const entry = this.requireEntry(id)
			entry.enabled = true
			await this.persistEnabled(entry)
			const beforeEpoch = this.epoch
			await this.startEntry(entry)
			if (this.epoch === beforeEpoch) this.bumpEpoch()
			await this.auditStore.record({
				actorId: actorId ?? null,
				action: 'plugin.enable',
				targetType: 'plugin',
				targetId: id,
				detail: { status: entry.status, source: entry.source, safeMode: this.safeMode },
			})
			return toRecord(entry)
		})
	}

	/**
	 * The first refusal among the plugins switching `id` off would stop. Admin-initiated switching
	 * asks this; a safety recall or an uninstall does not.
	 */
	async disableRefusal(id: string): Promise<DisableRefusal | null> {
		const guards = [id, ...this.requiredDependents(id)].flatMap(
			(each) => this.plugins.get(each)?.disableGuards ?? [],
		)
		let refusal: DisableRefusal | null = null
		await runSequential(guards, async (guard) => {
			refusal ??= await guard()
		})
		return refusal
	}

	/** Whether switching `id` on or off needs sudo. */
	toggleNeedsSudo(id: string, on: boolean): boolean {
		const touched = on ? [id] : [id, ...this.requiredDependents(id)]
		return touched.some(
			(each) => this.plugins.get(each)?.spec.sudo?.[on ? 'enable' : 'disable'] === true,
		)
	}

	/**
	 * Whether this config change needs sudo: it writes a secret, the plugin was installed (its config
	 * may hold anything) or has no schema, or a `sudo` field changes.
	 */
	async configNeedsSudo(id: string, rawConfig: unknown, secretCount: number): Promise<boolean> {
		const entry = this.requireEntry(id)
		const { spec } = entry
		if (secretCount > 0 || entry.source !== 'builtin' || spec.sudo?.config === true) {
			return true
		}
		if (!spec.config) return true
		if (rawConfig === undefined) return false
		const jsonSchema = toJsonSchemaSafe(spec.config)
		// Unreadable, so there is no telling which fields are sensitive.
		if (!jsonSchema) return true
		const paths = sudoPathsOf(jsonSchema)
		if (paths.length === 0) return false
		let next: unknown
		try {
			next = await validatePluginConfig(spec.config, rawConfig)
		} catch {
			// Refused before anything is written.
			return false
		}
		const stored = await this.configStore.get(id)
		let current: unknown
		try {
			current = stored ? await validatePluginConfig(spec.config, stored.value) : entry.parsedConfig
		} catch {
			return true
		}
		return paths.some((path) => !isDeepStrictEqual(valueAt(next, path), valueAt(current, path)))
	}

	async disablePlugin(id: string, actorId?: string | null): Promise<RegisteredPluginRecord> {
		return this.serialize(async () => {
			const entry = this.requireEntry(id)
			entry.enabled = false
			await this.persistEnabled(entry)
			const beforeEpoch = this.epoch
			await this.stopEntry(entry)
			entry.status = 'stopped'
			entry.error = undefined
			entry.missingDependencies = undefined
			if (this.epoch === beforeEpoch) this.bumpEpoch()
			await this.auditStore.record({
				actorId: actorId ?? null,
				action: 'plugin.disable',
				targetType: 'plugin',
				targetId: id,
				detail: { status: entry.status, source: entry.source },
			})
			return toRecord(entry)
		})
	}

	private async persistEnabled(entry: InternalPluginEntry): Promise<void> {
		const existing = await this.registryStore.getPlugin(entry.id)
		await this.registryStore.upsertPlugin({
			id: entry.id,
			version: entry.version ?? existing?.version ?? '0.0.0',
			source: existing?.source ?? entry.source,
			enabled: entry.enabled,
			status: existing?.status ?? entry.status,
			error: existing?.error ?? null,
		})
	}

	/**
	 * A keyring file that was not restored gets replaced by a fresh one, which opens none of the
	 * stored secrets; say so at start instead of failing later at each use.
	 */
	private async assertKeyringOpensSecrets(): Promise<void> {
		if (!this.db || !this.keyring) return
		await ensureRuntimeSystemSchema(this.db)
		const { rows } = await this.db.execute(`SELECT DISTINCT "kid" FROM "pluxum"."secrets"`)
		const kids = rows.flatMap((row) =>
			typeof row.kid === 'string' && row.kid !== 'plain' ? [row.kid] : [],
		)
		const { keys } = this.keyring
		if (kids.length === 0 || kids.some((kid) => Object.hasOwn(keys, kid))) return
		throw new Error(
			`The secret keyring holds none of the keys (${kids.join(', ')}) that the stored secrets are encrypted to. Restore the keyring file (PLUXUM_SECRET_KEY_FILE, by default secret-keyring.json in the data directory), or delete the rows of "pluxum"."secrets" and enter the secrets again.`,
		)
	}

	/** Applies admin-disabled state saved by an earlier process; fresh plugins stay enabled. */
	private async restorePersistedEnabled(): Promise<void> {
		let stored: Awaited<ReturnType<PluginRegistryStore['listPlugins']>>
		try {
			stored = await this.registryStore.listPlugins()
		} catch (error) {
			this.rootLogger.warn({ error }, 'Could not read persisted plugin enable state')
			return
		}
		for (const record of stored) {
			const entry = this.plugins.get(record.id)
			if (entry && !record.enabled) entry.enabled = false
		}
	}

	registerBuiltIn(ctor: PluxumPluginClass, options: RegisterPluginOptions = {}): void {
		const { ctor: validCtor, spec } = requirePluginClass(
			ctor,
			'Expected a plugin class created with definePlugin(...)',
		)
		this.registerEntry(validCtor, spec, { ...options, source: options.source ?? 'builtin' })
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
		const { ctor: candidate, spec } = requirePluginClass(
			unwrapDefaultExport(mod),
			`External plugin "${review.manifest.name}" entry "${review.entryPath}" must default-export a definePlugin(...) class`,
		)
		if (spec.id !== review.manifest.pluxum.id) {
			throw new Error(
				`External plugin ID mismatch: package.json declares "${review.manifest.pluxum.id}", module exports "${spec.id}"`,
			)
		}
		const bundle = await readPluginWebBundle(review.pluginDir, spec.id)
		const web = bundle && {
			id: spec.id,
			bundle,
			module: await this.importWebModule(pathToFileURL(bundle.serverPath).href),
		}
		const migrations = options.migrations ?? resolve(review.pluginDir, 'migrations')
		this.registerEntry(
			candidate,
			spec,
			{ ...options, source: options.source ?? 'external', migrations },
			review,
			web ?? undefined,
		)
		if (web) this.webDirs.set(web.bundle.mountId, web.bundle.dir)
		return review
	}

	/** Frontends of the running external plugins, ordered by plugin ID. */
	listWebFrontends(): readonly PluginWebFrontend[] {
		return [...this.plugins.values()]
			.flatMap((entry) => (entry.web && entry.status === 'running' ? [entry.web] : []))
			.toSorted((a, b) => (a.id < b.id ? -1 : 1))
	}

	/** Directory behind `/plugin-assets/<mountId>/`. */
	getWebAssetDir(mountId: string): string | undefined {
		return this.webDirs.get(mountId)
	}

	/** The plugin that provides `serviceName`, whether or not it is running. */
	getServiceProvider(serviceName: string): string | undefined {
		return this.serviceProviders.get(serviceName)
	}

	/** Applies the reviewed migrations of an external plugin before its code is imported. */
	async migrateExternal(id: string, scripts: readonly MigrationScript[]): Promise<void> {
		if (!this.db) return
		await runPluginMigrations(
			this.db,
			id,
			scripts,
			(message) => this.rootLogger.warn({ plugin: id }, message),
			{ allowEmptyRelease: true },
		)
	}

	async listAppliedMigrations(id: string): Promise<readonly string[]> {
		return this.db ? listAppliedMigrations(this.db, id) : []
	}

	/**
	 * Stops an external plugin with everything that depends on it and unregisters it. Follow up with
	 * `resumeExternal` to put it back, or with `activateExternal` / `startDependents` to go on.
	 * `withdrawWeb` also stops serving its frontend to pages that are already open.
	 */
	async suspendExternal(
		id: string,
		options: { readonly withdrawWeb?: boolean } = {},
	): Promise<SuspendedExternalPlugin> {
		return this.serialize(() => this.suspendEntry(id, options))
	}

	private async suspendEntry(
		id: string,
		options: { readonly withdrawWeb?: boolean },
	): Promise<SuspendedExternalPlugin> {
		const entry = this.requireEntry(id)
		if (entry.source !== 'external') throw new Error(`Plugin "${id}" is built in`)
		const wasRunning = entry.status === 'running'
		const dependents = wasRunning ? this.collectRunningDependents(id) : []
		await this.stopIds(dependents.toReversed())
		if (wasRunning) await this.stopSingle(entry)
		this.unregisterEntry(entry)
		if (options.withdrawWeb && entry.web) this.webDirs.delete(entry.web.bundle.mountId)
		// Node keeps the imported module in memory, so each removal brings the next restart closer.
		this.reloadCount += 1
		this.bumpEpoch()
		const suspended: SuspendedExternalPlugin = { id, wasRunning, dependents }
		this.suspendedEntries.set(suspended, entry)
		return suspended
	}

	async resumeExternal(suspended: SuspendedExternalPlugin): Promise<void> {
		return this.serialize(async () => {
			const entry = this.suspendedEntries.get(suspended)
			if (!entry) throw new Error(`Plugin "${suspended.id}" was not suspended by this runtime`)
			if (this.plugins.has(entry.id)) throw new Error(`Plugin "${entry.id}" is already registered`)
			this.suspendedEntries.delete(suspended)
			this.plugins.set(entry.id, entry)
			if (entry.spec.provides) this.serviceProviders.set(entry.spec.provides, entry.id)
			await this.bringUp([...(suspended.wasRunning ? [entry.id] : []), ...suspended.dependents])
			this.bumpEpoch()
		})
	}

	/** Starts what `suspendExternal` stopped; plugins that needed its service report it as missing. */
	async startDependents(suspended: SuspendedExternalPlugin): Promise<void> {
		return this.serialize(async () => {
			await this.bringUp(suspended.dependents)
			this.bumpEpoch()
		})
	}

	/**
	 * Imports, registers, and starts an installed plugin, then (re)starts what can use its service.
	 * Unlike `start`, a plugin that does not come up is unregistered again and the call throws.
	 */
	async activateExternal(
		pluginDir: string,
		options: {
			readonly enabled?: boolean
			readonly replaces?: SuspendedExternalPlugin
		} = {},
	): Promise<RegisteredPluginRecord> {
		return this.serialize(async () => {
			const review = await this.loadExternal(pluginDir)
			const entry = this.requireEntry(review.manifest.pluxum.id)
			entry.enabled = options.enabled ?? true
			await this.bringUp([entry.id, ...(options.replaces?.dependents ?? [])])
			const failed =
				entry.enabled && !this.safeMode && this.getState(entry.id)?.status !== 'running'
			if (failed) this.unregisterEntry(entry)
			this.bumpEpoch()
			if (failed) {
				throw new PluginActivationError(
					entry.id,
					`Plugin "${entry.id}" did not start: ${entry.error?.message ?? 'unknown error'}`,
					{ cause: entry.error },
				)
			}
			return toRecord(entry)
		})
	}

	private unregisterEntry(entry: InternalPluginEntry): void {
		this.plugins.delete(entry.id)
		if (entry.spec.provides && this.serviceProviders.get(entry.spec.provides) === entry.id) {
			this.serviceProviders.delete(entry.spec.provides)
		}
	}

	private registerEntry(
		ctor: PluxumPluginClass,
		spec: AnyPluginSpec,
		options: RegisterPluginOptions,
		manifest?: StaticPluginReview,
		web?: PluginWebFrontend,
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
			source: options.source ?? 'builtin',
			enabled: true,
			version: manifest?.manifest.version,
			status: 'registered',
			rawConfig: options.config,
			hasExplicitConfig: options.config !== undefined,
			initialConfig: options.initialConfig,
			parsedConfig: undefined,
			db: options.db,
			migrations: options.migrations,
			rawRedisKeys: options.rawRedisKeys ?? false,
			manifest,
			web,
			disposers: [],
			configListeners: [],
			disableGuards: [],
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

	/** Running plugins that would lose a required service if `id` stopped, in start order. */
	requiredDependents(id: string): readonly string[] {
		if (this.plugins.get(id)?.status !== 'running') return []
		const lost = new Set([id])
		for (const next of this.startOrder()) {
			const entry = this.plugins.get(next)
			const needsLost = (entry?.spec.inject ?? []).some((service) => {
				const provider = this.serviceProviders.get(service)
				return provider !== undefined && lost.has(provider)
			})
			if (entry?.status === 'running' && needsLost) lost.add(next)
		}
		lost.delete(id)
		return [...lost]
	}

	async startAll(): Promise<void> {
		return this.serialize(async () => {
			if (!this.eventLoop.enabled) {
				this.eventLoop.start()
			}
			await this.assertKeyringOpensSecrets()
			await this.restorePersistedEnabled()
			const topo = topoSortPlugins(this.descriptorsOf(this.plugins.values()))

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

			await this.startIds(topo.order)
			if (topo.order.length > 0) {
				this.bumpEpoch()
			}
		})
	}

	async start(id: string): Promise<void> {
		return this.serialize(() => this.startEntry(this.requireEntry(id)))
	}

	private async startEntry(entry: InternalPluginEntry): Promise<void> {
		if (entry.status === 'running') return
		await this.bringUp([entry.id])
		this.bumpEpoch()
	}

	/**
	 * Starts `ids` and, providers first, every enabled plugin that stopped for want of a service.
	 * Running plugins that can use a service which is about to appear restart to pick it up, together
	 * with everything that registered with them.
	 */
	private async bringUp(ids: readonly string[]): Promise<void> {
		const mayRun = (entry: InternalPluginEntry) =>
			entry.enabled && !(this.safeMode && entry.source === 'external')
		const candidates = new Set(ids)
		for (const entry of this.plugins.values()) {
			// Only plugins paused for a missing service auto-resume; an explicitly stopped one stays stopped.
			if (entry.status === 'missing-deps' && mayRun(entry)) candidates.add(entry.id)
		}
		const sorted = this.startOrder()
		// The sort leaves out plugins without a provider; named ones still report what they miss.
		const order = [...sorted, ...ids.filter((id) => !sorted.includes(id))]

		const appearing = new Set<string>()
		for (const id of order) {
			const entry = this.plugins.get(id)
			const service = entry?.spec.provides
			if (!entry || !service || !candidates.has(id) || !mayRun(entry)) continue
			if (this.activeServices.has(service)) continue
			const satisfied = (entry.spec.inject ?? []).every(
				(needed) => this.activeServices.has(needed) || appearing.has(needed),
			)
			if (satisfied) appearing.add(service)
		}
		const stale = new Set<string>()
		for (const entry of this.plugins.values()) {
			if (entry.status !== 'running') continue
			if (!(entry.spec.optional ?? []).some((service) => appearing.has(service))) continue
			for (const id of [entry.id, ...this.collectRunningDependents(entry.id)]) stale.add(id)
		}

		await this.stopIds(order.filter((id) => stale.has(id)).toReversed())
		await this.startIds(
			order.filter((id) => stale.has(id) || candidates.has(id)),
			true,
		)
	}

	async stop(id: string): Promise<void> {
		return this.serialize(() => this.stopEntry(this.requireEntry(id)))
	}

	private async stopEntry(entry: InternalPluginEntry): Promise<void> {
		if (entry.status !== 'running') return

		const dependents = this.collectRunningDependents(entry.id)
		await this.stopIds(dependents.toReversed())
		await this.stopSingle(entry)

		// Those that need the service report it as missing; the others come back without it.
		await this.startIds(dependents)
		this.bumpEpoch()
	}

	/**
	 * Marks a plugin as failed (e.g., when a dev-mode migration fails) without crashing the host.
	 * Stops the plugin and cascades to dependents cleanly.
	 */
	async setPluginFailed(id: string, error: Error): Promise<void> {
		return this.serialize(async () => {
			const entry = this.requireEntry(id)
			if (entry.status === 'running') {
				await this.stopEntry(entry)
			} else {
				this.bumpEpoch()
			}
			entry.status = 'failed'
			entry.error = error
		})
	}

	async reloadModule(id: string, moduleExports: unknown): Promise<void> {
		const candidate = unwrapDefaultExport(moduleExports)
		if (!isPluxumPluginClass(candidate)) {
			throw new TypeError(
				`Reloaded module for plugin "${id}" must default-export a definePlugin(...) class`,
			)
		}
		await this.reload(id, candidate)
	}

	async reload(id: string, nextCtor?: PluxumPluginClass): Promise<void> {
		return this.serialize(() => this.reloadEntry(this.requireEntry(id), nextCtor))
	}

	private async reloadEntry(
		entry: InternalPluginEntry,
		nextCtor?: PluxumPluginClass,
	): Promise<void> {
		const dependents = entry.status === 'running' ? this.collectRunningDependents(entry.id) : []

		await this.stopIds(dependents.toReversed())
		if (entry.status === 'running') {
			await this.stopSingle(entry)
		}

		if (nextCtor) {
			const { ctor: validCtor, spec: nextSpec } = requirePluginClass(
				nextCtor,
				'reload() requires a valid definePlugin(...) class',
			)
			if (nextSpec.id !== entry.id) {
				throw new Error(`Reloaded class ID mismatch for plugin "${entry.id}"`)
			}
			entry.ctor = validCtor
			entry.spec = nextSpec
		}

		await this.bringUp([entry.id, ...dependents])

		// Only a reload that brought the module back counts toward the restart suggestion.
		if (this.getState(entry.id)?.status === 'running') this.reloadCount += 1
		this.bumpEpoch()
	}

	/**
	 * Stores secrets first, then the config (the revision check is atomic), then applies:
	 * `onConfigChange` listeners get the new value, or without any the plugin hot-restarts. When that
	 * fails, the previous config and secrets are put back. A change of secrets alone is applied the
	 * same way, so a running plugin reads them.
	 */
	async updateConfig(id: string, rawConfig: unknown, options?: UpdateConfigOptions): Promise<void> {
		const entry = this.requireEntry(id)
		return this.serialize(() =>
			this.applyChange(entry, rawConfig, options?.secrets ?? [], options ?? {}),
		)
	}

	/** `rawConfig` is `undefined` when only secrets change. */
	private async applyChange(
		entry: InternalPluginEntry,
		rawConfig: unknown,
		secrets: readonly SecretChange[],
		options: UpdateConfigOptions,
	): Promise<void> {
		for (const [key, input] of secrets) this.assertSecretInput(key, input)
		const { expectedRevision, actorId } = options
		const changesConfig = rawConfig !== undefined
		const stored = await this.configStore.get(entry.id)
		const { rawConfig: prevRaw, hasExplicitConfig: prevExplicit, parsedConfig: prev } = entry
		let next: unknown = prev
		if (changesConfig) {
			next = await validatePluginConfig(entry.spec.config, rawConfig)
			const revision = stored?.revision ?? 0
			if (expectedRevision !== undefined && expectedRevision !== revision) {
				throw new ConfigRevisionConflictError(entry.id, expectedRevision, revision)
			}
			await this.assertSecretReentry(entry, stored?.value, next, secrets)
		}

		const restoreSecrets = await this.writeSecrets(entry, secrets)
		let revision = stored?.revision ?? 0
		if (changesConfig) {
			try {
				revision = (await this.configStore.set(entry.id, next, expectedRevision)).revision
			} catch (error) {
				await restoreSecrets()
				throw error
			}
			entry.rawConfig = rawConfig
			entry.hasExplicitConfig = true
			entry.parsedConfig = next
		}

		const report = (failure: unknown) =>
			this.rootLogger.error({ plugin: entry.id, error: failure }, 'Config rollback failed')
		const restore = async (): Promise<void> => {
			await restoreSecrets()
			if (!changesConfig) return
			entry.rawConfig = prevRaw
			entry.hasExplicitConfig = prevExplicit
			entry.parsedConfig = prev
			// A newer write from elsewhere wins over the rollback.
			await this.configStore.set(entry.id, prev, revision).catch(report)
		}
		const audit = async (action: string, detail: Record<string, unknown>): Promise<void> => {
			if (actorId === undefined || !changesConfig) return
			await this.auditStore.record({
				actorId,
				action,
				targetType: 'config',
				targetId: entry.id,
				detail,
			})
		}

		if (entry.status === 'running') {
			try {
				await this.metrics.measure(entry.id, 'hook', 'config.update', () =>
					this.applyRunningConfig(entry, next, prev, restore, changesConfig),
				)
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				await audit('config.update_failed', { revision, error: message })
				throw error
			}
		}
		await runSequential(secrets, async ([key, input]) => {
			await this.auditStore.record({
				actorId: actorId ?? null,
				action: input === null ? 'secret.delete' : 'secret.set',
				targetType: 'secret',
				targetId: `${entry.id}:${key}`,
				detail: {
					pluginId: entry.id,
					key,
					...(input?.kind === 'jwe' ? { encrypted: true, kid: input.kid } : {}),
				},
			})
		})
		await audit('config.update', { revision })
	}

	private assertSecretInput(key: string, input: SecretInput | null): void {
		if (!key.trim()) {
			throw new TypeError('Secret key must be a non-empty string')
		}
		if (input?.kind !== 'jwe') return
		if (!this.secretStore.setEncrypted) {
			throw new Error('This runtime secret store does not accept pre-encrypted secrets')
		}
		if (!this.keyring) {
			throw new Error('No secret keyring is configured; encrypted secrets cannot be stored')
		}
		if (!Object.hasOwn(this.keyring.keys, input.kid)) {
			throw new TypeError(`Unknown secret key id "${input.kid}"`)
		}
	}

	/** Refuses to send a stored secret somewhere new unless it is submitted again. */
	private async assertSecretReentry(
		entry: InternalPluginEntry,
		storedValue: unknown,
		next: unknown,
		secrets: readonly SecretChange[],
	): Promise<void> {
		const targets = secretTargetsOf(toJsonSchemaSafe(entry.spec.config))
		if (targets.length === 0) return
		const before = storedValue ?? entry.rawConfig ?? entry.initialConfig
		const prev = await validatePluginConfig(entry.spec.config, before).catch(() => before)
		const kept = new Set(await this.listSecretKeys(entry.id))
		for (const [key, input] of secrets) if (input !== null) kept.delete(key)
		for (const { path, secret } of targets) {
			const after = valueAt(next, path)
			if (!kept.has(secret) || after === undefined || after === '') continue
			if (!isDeepStrictEqual(valueAt(prev, path), after)) {
				throw new SecretReentryRequiredError(path.join('.'), secret)
			}
		}
	}

	/**
	 * Applies secret changes and returns how to take the new values back. Deletions stay, so a leaked
	 * secret is not revived by a plugin that fails without it.
	 */
	private async writeSecrets(
		entry: InternalPluginEntry,
		secrets: readonly SecretChange[],
	): Promise<() => Promise<void>> {
		const { id } = entry
		const written: Array<() => Promise<void>> = []
		const restore = () =>
			runSequential(written.splice(0).toReversed(), async (undo) => {
				await undo().catch((error: unknown) =>
					this.rootLogger.error({ plugin: id, error }, 'Secret rollback failed'),
				)
			})
		await runSequential(secrets, async ([key, input]) => {
			try {
				if (input === null) {
					await this.secretStore.delete(id, key)
					return
				}
				// An unreadable old value is not restored: replacing it is the repair.
				const before = await this.secretStore.get(id, key).catch(() => undefined)
				if (input.kind === 'jwe') {
					await this.secretStore.setEncrypted?.(id, key, input.jwe, input.kid)
				} else {
					await this.secretStore.set(id, key, input.value)
				}
				if (before === undefined) return
				written.push(() =>
					before === null
						? this.secretStore.delete(id, key)
						: this.secretStore.set(id, key, before),
				)
			} catch (error) {
				await restore()
				throw new SecretWriteError(key, error)
			}
		})
		return restore
	}

	/** Hands a stored config to a running plugin; on failure puts the previous one back and throws. */
	private async applyRunningConfig(
		entry: InternalPluginEntry,
		next: unknown,
		prev: unknown,
		restore: () => Promise<void>,
		changesConfig: boolean,
	): Promise<void> {
		const live = entry.liveConfigRef
		if (!live || entry.configListeners.length === 0) {
			await this.reloadEntry(entry)
			if (this.getState(entry.id)?.status === 'running') return
			const cause = entry.error
			await restore()
			// Bring the plugin back on what it ran with before.
			await this.reloadEntry(entry)
			const [change, previous] = changesConfig
				? ['config', 'config was']
				: ['secrets', 'secrets were']
			throw new ConfigApplyError(
				entry.id,
				`Plugin "${entry.id}" failed to restart with the new ${change}; the previous ${previous} restored${cause ? `: ${cause.message}` : ''}`,
				{ cause },
			)
		}
		live.current = next
		const applied: ConfigListener[] = []
		try {
			await runSequential(entry.configListeners, async (listener) => {
				await listener(next, prev)
				applied.push(listener)
			})
		} catch (error) {
			await restore()
			live.current = prev
			await runSequential(applied.toReversed(), async (listener) => {
				try {
					await listener(prev, next)
				} catch (failure) {
					this.rootLogger.error({ plugin: entry.id, error: failure }, 'Config rollback failed')
				}
			})
			throw error
		}
	}

	async close(): Promise<void> {
		return this.serialize(async () => {
			const running = [...this.plugins.values()].filter((entry) => entry.status === 'running')
			const stopOrder = topoSortPlugins(this.descriptorsOf(running)).order.toReversed()
			await this.stopIds(stopOrder, true)
			await this.stopIds([...this.plugins.keys()], true)
			await this.jobsManager.close()
			await this.cacheManager.close()
			await this.workersManager?.close()
			this.eventLoop.stop()
		})
	}

	private startOrder(): readonly string[] {
		return topoSortPlugins(this.descriptorsOf(this.plugins.values())).order
	}

	private descriptorsOf(entries: Iterable<InternalPluginEntry>) {
		return [...entries].map((entry) => ({
			id: entry.id,
			inject: entry.spec.inject,
			optional: entry.spec.optional,
			provides: entry.spec.provides,
		}))
	}

	private startIds(ids: readonly string[], skipRunning = false): Promise<void> {
		return runSequential(ids, async (id) => {
			const entry = this.plugins.get(id)
			if (entry && (!skipRunning || entry.status !== 'running')) await this.startSingle(entry)
		})
	}

	private stopIds(ids: readonly string[], onlyRunning = false): Promise<void> {
		return runSequential(ids, async (id) => {
			const entry = this.plugins.get(id)
			if (entry && (!onlyRunning || entry.status === 'running')) await this.stopSingle(entry)
		})
	}

	private requireEntry(id: string): InternalPluginEntry {
		const entry = this.plugins.get(id)
		if (!entry) throw new Error(`Unknown plugin "${id}"`)
		return entry
	}

	/** Running plugins that use `rootId` directly or through each other, in start order. */
	private collectRunningDependents(rootId: string): string[] {
		const affected = new Set<string>()
		let changed = true
		while (changed) {
			changed = false
			for (const entry of this.plugins.values()) {
				if (entry.status !== 'running' || affected.has(entry.id) || entry.id === rootId) continue
				const used = [...(entry.spec.inject ?? []), ...(entry.spec.optional ?? [])]
				const dependsOnAffected = used.some((service) => {
					const provider = this.serviceProviders.get(service)
					return provider !== undefined && (provider === rootId || affected.has(provider))
				})
				if (dependsOnAffected) {
					affected.add(entry.id)
					changed = true
				}
			}
		}
		return this.startOrder().filter((id) => affected.has(id))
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
			onBeforeDisable(guard) {
				entry.disableGuards.push(guard)
				return () => {
					const idx = entry.disableGuards.indexOf(guard)
					if (idx !== -1) entry.disableGuards.splice(idx, 1)
				}
			},
			secrets: {
				get: (key) => secretStore.get(pluginId, key),
				set: (key, plaintext) => secretStore.set(pluginId, key, plaintext),
				delete: (key) => secretStore.delete(pluginId, key),
			},
			db: resolvedDb,
			jobs: this.jobsManager.forPlugin(pluginId),
			cache: this.cacheManager.forPlugin(pluginId),
			rates: this.ratesManager.forPlugin(pluginId),
			storage: this.storageManager ? this.storageManager.forPlugin(pluginId) : UNCONFIGURED_STORAGE,
			workers: this.workersManager ? this.workersManager.forPlugin(pluginId) : UNCONFIGURED_WORKERS,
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
		if (this.safeMode && entry.source === 'external') {
			entry.status = 'stopped'
			entry.error = undefined
			entry.missingDependencies = undefined
			this.rootLogger.warn({ plugin: entry.id }, 'Skipping external plugin in safe mode')
			return
		}
		if (!entry.enabled) {
			entry.status = 'stopped'
			entry.error = undefined
			entry.missingDependencies = undefined
			return
		}
		entry.error = undefined
		entry.missingDependencies = undefined
		entry.disposers = []
		entry.configListeners = []
		entry.disableGuards = []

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
				await runPluginMigrations(
					this.db,
					entry.id,
					entry.migrations,
					(message) => this.rootLogger.warn({ plugin: entry.id }, message),
					{ allowEmptyRelease: entry.source === 'external' },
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

			const provided: unknown = await this.metrics.measure(entry.id, 'hook', 'setup', () =>
				instance.setup(),
			)
			if (entry.spec.provides) {
				this.activeServices.set(entry.spec.provides, provided)
			}
			entry.status = 'running'
		} catch (error) {
			entry.status = 'failed'
			entry.error = error instanceof Error ? error : new Error(String(error))
			this.rootLogger.error({ plugin: entry.id, error: entry.error }, 'Plugin failed to start')
			await this.teardownSingle(entry)
		}
	}

	private async stopSingle(entry: InternalPluginEntry): Promise<void> {
		await this.metrics.measure(entry.id, 'hook', 'dispose', () => this.teardownSingle(entry))
		entry.status = 'stopped'
	}

	private async teardownSingle(entry: InternalPluginEntry): Promise<void> {
		if (entry.spec.provides) {
			this.activeServices.delete(entry.spec.provides)
		}
		await this.runDisposers(entry)
		await this.jobsManager.disposePlugin(entry.id)
		this.secretStore.clearPluginCache(entry.id)
		entry.configListeners = []
		entry.disableGuards = []
		entry.liveConfigRef = undefined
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

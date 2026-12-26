import { createHash } from 'node:crypto'
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec'
import type { PgDatabase, PgQueryResultHKT, PgSchema } from 'drizzle-orm/pg-core'
import { pgSchema } from 'drizzle-orm/pg-core'

/**
 * Backend packages kept single-instance by the host and mapped via Node 24
 * `module.registerHooks()` when loading external plugins.
 */
export const BACKEND_SHARED_MODULES: readonly [
	'@pluxum/sdk',
	'@pluxum/sdk/web',
	'better-result',
	'drizzle-orm',
	'drizzle-orm/pg-core',
] = ['@pluxum/sdk', '@pluxum/sdk/web', 'better-result', 'drizzle-orm', 'drizzle-orm/pg-core']

export { FRONTEND_SHARED_MODULES } from './shared-modules.ts'
export type * from './services.ts'

/**
 * Version of the plugin contract this host implements, which a plugin's `pluxum.engine` range must
 * accept. Something new to build on (a slot, a service, a hook, a field) moves the minor, so a plugin
 * that needs it can say `^1.1.0` and older hosts refuse it. A breaking change to the SDK or a shared
 * module moves the major. A release that does neither leaves it alone.
 *
 * - 1.1.0: the `post.reactions` slot, `useNavigationGuard` and `whenPageUnlocks` in `@pluxum/ui`.
 * - 1.2.0: `rate` on ext actions, `forum.screenText`, `anonymous` and `scheduled` on write events,
 *   `ownerId` on a bot's principal. Removed unused web exports (`commands`, `hotkeys`, `admin.pages`,
 *   `WebPluginProvider`, `WebPluginContext`, `useForum`, `usePluginConfig`, `PluginSlot`), which
 *   the host never mounted or read.
 * - 1.3.0: `sudo` on a plugin definition, `ctx.onBeforeDisable`, and the `sudo`, `moduleSwitch`
 *   and `requires` config hints with the `boards` widget.
 */
export const PLUGIN_API_VERSION = '1.3.0'

export const PLUGIN_ID_RE: RegExp = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

export type ReplaceHyphen<S extends string> = S extends `${infer Head}-${infer Tail}`
	? `${Head}_${ReplaceHyphen<Tail>}`
	: S

export type PluginSchemaName<TId extends string> = `plugin_${ReplaceHyphen<TId>}`

function assertPluginId(id: string): void {
	if (!PLUGIN_ID_RE.test(id)) {
		throw new TypeError(
			`Invalid plugin ID "${id}": must match ${PLUGIN_ID_RE.source} (lowercase words separated by hyphens)`,
		)
	}
}

/** Computes the PostgreSQL schema name (`plugin_<id>`) for a plugin ID. */
export function pluginSchemaName<TId extends string>(id: TId): PluginSchemaName<TId> {
	assertPluginId(id)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- template-literal ReplaceHyphen mirrors runtime replaceAll('-', '_')
	return `plugin_${id.replaceAll('-', '_')}` as PluginSchemaName<TId>
}

/** Derives a deterministic RFC 9562 UUIDv8 from a seed string (e.g. for idempotent notification IDs). */
export function deterministicUuid(seed: string): string {
	const digest = createHash('sha256').update(seed).digest()
	digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x80
	digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80
	const hex = digest.subarray(0, 16).toString('hex')
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** True when `error` or any nested `.cause` is a PostgreSQL unique-constraint violation (`23505`). */
export function isUniqueViolation(error: unknown): boolean {
	for (let current: unknown = error; current && typeof current === 'object';) {
		if (Reflect.get(current, 'code') === '23505') return true
		current = Reflect.get(current, 'cause')
	}
	return false
}

/** Creates a schema-qualified Drizzle `pgSchema` bound to `plugin_<id>`. */
export function pluginSchema<TId extends string>(id: TId): PgSchema<PluginSchemaName<TId>> {
	return pgSchema(pluginSchemaName(id))
}

/**
 * Drizzle database handle injected at `this.ctx.db`.
 * Uses `PgQueryResultHKT` so plugins stay independent of `node-postgres` vs `pglite`.
 */
export type PluginDatabase<TSchema extends Record<string, unknown> = Record<string, never>> =
	PgDatabase<PgQueryResultHKT, TSchema>

/** Any schema implementing Standard Schema + Standard JSON Schema (e.g. Zod 4). */
export type ConfigSchema<TInput = unknown, TOutput = TInput> = StandardSchemaV1<TInput, TOutput> &
	StandardJSONSchemaV1<TInput, TOutput>

export type UiControl = 'select' | 'segmented' | 'radio'
export type UiWidget =
	| 'text'
	| 'textarea'
	| 'password'
	| 'url'
	| 'number'
	| 'switch'
	| 'locale-group'
	/** Boards picked by name; the field holds their slugs as a list, or as `a,b` in a string. */
	| 'boards'

export interface UiMeta {
	readonly placeholder?: string
	readonly step?: number
	readonly enumLabels?: Readonly<Record<string, string>>
	readonly variantLabels?: Readonly<Record<string, string>>
	readonly control?: UiControl
	readonly itemLabel?: string
	readonly addLabel?: string
	readonly defaultItem?: Readonly<Record<string, unknown>>
	readonly widget?: UiWidget
	/**
	 * On a field that says where a secret is sent (an issuer, a server address): that secret's key.
	 * Changing the field while the secret is stored requires entering the secret again.
	 */
	readonly secretTarget?: string
	/**
	 * Changing this field asks the admin to verify their identity again; on the schema itself, so
	 * does changing anything in it. A `secretTarget` field is one without saying so.
	 */
	readonly sudo?: boolean
	/** A boolean that is the module's own on/off: the admin page's one switch turns it too. */
	readonly moduleSwitch?: boolean
	/** Booleans (by field path) that must be on for this one; the form turns them on and off together. */
	readonly requires?: readonly string[]
}

export interface JsonSchemaLocaleMeta {
	readonly title?: string
	readonly description?: string
	readonly placeholder?: string
	readonly itemLabel?: string
	readonly addLabel?: string
	readonly enumLabels?: Readonly<Record<string, string>>
}

export interface JsonSchemaFieldMeta {
	readonly title?: string
	readonly description?: string
	readonly 'x-ui'?: UiMeta
	readonly 'x-i18n'?: Readonly<Record<string, JsonSchemaLocaleMeta>>
}

/** Converts a Standard JSON Schema into a plain JSON Schema object for `/admin` forms. */
export function schemaToJsonSchema(
	schema: StandardJSONSchemaV1,
	target: StandardJSONSchemaV1.Target = 'draft-2020-12',
): Record<string, unknown> {
	return schema['~standard'].jsonSchema.input({ target })
}

/** Open interface extended via `declare module '@pluxum/sdk'` by service-providing plugins. */
export interface Services {}

export type ServiceName = [keyof Services] extends [never]
	? string
	: Extract<keyof Services, string>

export type ServiceValue<K extends string> = K extends keyof Services ? Services[K] : unknown

/** Unique non-global symbol verifying single-instance SDK sharing across host and plugins. */
export const PLUGIN_SPEC: unique symbol = Symbol('pluxum.plugin.spec')

export class ServiceUnavailableError extends Error {
	readonly code = 'SERVICE_UNAVAILABLE' as const
	readonly serviceName: string

	constructor(serviceName: string, message?: string) {
		super(message ?? `Service "${serviceName}" is unavailable`)
		this.name = 'ServiceUnavailableError'
		this.serviceName = serviceName
	}
}

export interface PluginLogger {
	debug(message: string, context?: Readonly<Record<string, unknown>>): void
	info(message: string, context?: Readonly<Record<string, unknown>>): void
	warn(message: string, context?: Readonly<Record<string, unknown>>): void
	error(message: string, context?: Readonly<Record<string, unknown>>): void
	child(bindings: Readonly<Record<string, unknown>>): PluginLogger
}

export interface PluginSecrets {
	get(key: string): Promise<string | null>
	set(key: string, plaintext: string): Promise<void>
	delete(key: string): Promise<void>
}

export interface PluginJobEnqueueOptions {
	readonly startAfter?: Date | number | string
	readonly retryLimit?: number
}

export interface PluginJobs {
	every(interval: string, name: string, handler: () => void | Promise<void>): Promise<void>
	enqueue(name: string, payload?: unknown, options?: PluginJobEnqueueOptions): Promise<void>
	work(name: string, handler: (payload: unknown) => void | Promise<void>): Promise<void>
	memoryEvery(interval: string, name: string, handler: () => void | Promise<void>): () => void
}

export interface PluginCache {
	get<T = unknown>(key: string): Promise<T | undefined>
	set(key: string, value: unknown, ttlMs?: number): Promise<void>
	delete(key: string): Promise<void>
	clear(): Promise<void>
}

export interface RateConsumeResult {
	readonly allowed: boolean
	readonly remaining: number
	readonly resetAt: number
	readonly retryAfterMs: number
}

export interface PluginRates {
	consume(key: string, limit: number, windowMs: number, cost?: number): Promise<RateConsumeResult>
}

export interface StoredObject {
	readonly body: Uint8Array
	readonly contentType: string
	readonly etag?: string
}

export interface PluginStorage {
	put(
		key: string,
		body: Uint8Array | string,
		options?: Readonly<{ contentType?: string }>,
	): Promise<void>
	get(key: string): Promise<StoredObject | null>
	delete(key: string): Promise<void>
	exists(key: string): Promise<boolean>
}

export interface PluginWorkers {
	run<TResult = unknown>(taskName: string, ...args: readonly unknown[]): Promise<TResult>
}

export interface PluginHttpRequestInit extends RequestInit {
	/** Errors the response body past this many bytes (default 2 MiB). */
	readonly maxResponseBytes?: number
	/** Deadline for the whole exchange, body included (default 10 s). */
	readonly timeoutMs?: number
}

export interface PluginHttp {
	/** The body streams; read or cancel it. */
	fetch(url: string, init?: PluginHttpRequestInit): Promise<Response>
}

export interface RedisScriptDefinition<TResult = unknown> {
	readonly name: string
	readonly source: string
	readonly numberOfKeys: number
	readonly readOnly?: boolean
	readonly decode?: (reply: unknown) => TResult
}

export interface PluginRedis {
	readonly available: boolean
	ping(connectionId?: string): Promise<number>
	evalScript<TResult = unknown>(
		script: RedisScriptDefinition<TResult>,
		input: Readonly<{ keys: readonly string[]; args: readonly string[] }>,
		connectionId?: string,
	): Promise<TResult>
}

/** Protocol scopes a raw handler may answer: `/.well-known`, `/nodeinfo`, `/ap` and `/mcp`. */
export type RawScope = 'well-known' | 'nodeinfo' | 'ap' | 'mcp'
/** The fixed parts of the URL space plugins can serve; `forum` is `/api/forum`, owned by `api`. */
export type IngressScope = 'forum' | RawScope

export interface HttpIngress {
	/** Takes over one scope; throws for an unknown scope or one that is already taken. */
	mount(
		scope: IngressScope,
		app: { fetch(request: Request): Response | Promise<Response> },
	): () => void
}

export interface PluginContext<
	TConfig = Record<string, never>,
	TDatabase extends Record<string, unknown> | undefined = undefined,
> {
	readonly pluginId: string
	readonly log: PluginLogger
	readonly config: TConfig
	onConfigChange(listener: (next: TConfig, prev: TConfig) => void | Promise<void>): () => void
	/**
	 * Asked before an admin switches off this plugin, or one it cannot run without. Answering with a
	 * refusal keeps it on, for when stopping would lock people out.
	 */
	onBeforeDisable(guard: () => DisableRefusal | null | Promise<DisableRefusal | null>): () => void
	readonly secrets: PluginSecrets
	readonly db: TDatabase extends Record<string, unknown> ? PluginDatabase<TDatabase> : undefined
	readonly jobs: PluginJobs
	readonly cache: PluginCache
	readonly rates: PluginRates
	readonly storage: PluginStorage
	readonly workers: PluginWorkers
	readonly http: PluginHttp
	/** Redis scripts whose keys are prefixed `pluxum:plugin:<id>:`; derive other keys from `KEYS`. */
	readonly redis: PluginRedis
	/** Un-prefixed keys, only when the host registers the plugin with `rawRedisKeys`. */
	readonly rawRedis?: PluginRedis
	onDispose(fn: () => void | Promise<void>): void
}

export type ResolvedConfig<TConfig extends ConfigSchema | undefined> = TConfig extends ConfigSchema
	? StandardSchemaV1.InferOutput<TConfig>
	: Record<string, never>

export type InjectedServices<TInject extends ServiceName, TOptional extends ServiceName> = {
	readonly [K in TInject]: ServiceValue<K>
} & {
	readonly [K in TOptional]?: ServiceValue<K>
}

export type PluginSetupReturn<TProvides extends ServiceName | undefined> = [TProvides] extends [
	ServiceName,
]
	? ServiceValue<TProvides> | Promise<ServiceValue<TProvides>>
	: void | Promise<void>

export interface PluginSpec<
	TId extends string = string,
	TInject extends ServiceName = never,
	TOptional extends ServiceName = never,
	TProvides extends ServiceName | undefined = undefined,
	TConfig extends ConfigSchema | undefined = undefined,
	TDatabase extends Record<string, unknown> | undefined = undefined,
> {
	readonly id: TId
	readonly inject?: readonly TInject[]
	readonly optional?: readonly TOptional[]
	readonly provides?: TProvides
	readonly config?: TConfig
	readonly database?: TDatabase
	readonly sudo?: PluginSudo
}

/**
 * Which admin changes to a plugin need sudo (the admin verifying again). Fields can say it one by
 * one with the `sudo` config hint. Changing an installed plugin's config always needs it.
 */
export type PluginSudo = Readonly<{
	config?: boolean
	enable?: boolean
	disable?: boolean
}>

/** Why a plugin will not be switched off. `message` is shown to the admin who tried. */
export type DisableRefusal = Readonly<{ code: string; message: string }>

export type AnyPluginSpec = Readonly<{
	id: string
	inject?: readonly string[]
	optional?: readonly string[]
	provides?: string
	config?: ConfigSchema
	database?: Record<string, unknown>
	sudo?: PluginSudo
}>

export interface PluxumPluginInstanceBase<
	TId extends string = string,
	TProvides extends ServiceName | undefined = undefined,
	TConfig extends ConfigSchema | undefined = undefined,
	TDatabase extends Record<string, unknown> | undefined = undefined,
> {
	readonly id: TId
	readonly ctx: PluginContext<ResolvedConfig<TConfig>, TDatabase>
	setup(): PluginSetupReturn<TProvides>
}

export type PluxumPluginInstance<
	TId extends string = string,
	TInject extends ServiceName = never,
	TOptional extends ServiceName = never,
	TProvides extends ServiceName | undefined = undefined,
	TConfig extends ConfigSchema | undefined = undefined,
	TDatabase extends Record<string, unknown> | undefined = undefined,
> = PluxumPluginInstanceBase<TId, TProvides, TConfig, TDatabase> &
	InjectedServices<TInject, TOptional>

export type PluginConstructor<
	TId extends string,
	TInject extends ServiceName,
	TOptional extends ServiceName,
	TProvides extends ServiceName | undefined,
	TConfig extends ConfigSchema | undefined,
	TDatabase extends Record<string, unknown> | undefined,
> = {
	readonly [PLUGIN_SPEC]: PluginSpec<TId, TInject, TOptional, TProvides, TConfig, TDatabase>
	new (
		ctx: PluginContext<ResolvedConfig<TConfig>, TDatabase>,
		services: InjectedServices<TInject, TOptional>,
	): PluxumPluginInstance<TId, TInject, TOptional, TProvides, TConfig, TDatabase>
}

export interface PluxumPluginClass<TInstance = unknown> {
	readonly [PLUGIN_SPEC]: AnyPluginSpec
	// oxlint-disable-next-line typescript/no-explicit-any -- plugin classes narrow ctx.config, ctx.db, and injected services contravariantly
	new (
		ctx: PluginContext<any, any>,
		services: any,
	): TInstance & {
		readonly id: string
		// oxlint-disable-next-line typescript/no-explicit-any
		readonly ctx: PluginContext<any, any>
		setup(): unknown
	}
}

const RESERVED_INSTANCE_KEYS = new Set(['id', 'ctx', 'setup', 'constructor', '__proto__'])

function validateServiceList(
	pluginId: string,
	kind: 'inject' | 'optional',
	names: readonly string[] | undefined,
): readonly string[] {
	if (names === undefined) return []
	const seen = new Set<string>()
	for (const name of names) {
		if (typeof name !== 'string' || name.length === 0) {
			throw new TypeError(`Plugin "${pluginId}" declares an empty ${kind} service name`)
		}
		if (RESERVED_INSTANCE_KEYS.has(name)) {
			throw new TypeError(`Plugin "${pluginId}" cannot ${kind} reserved property name "${name}"`)
		}
		if (seen.has(name)) {
			throw new TypeError(`Plugin "${pluginId}" declares duplicate ${kind} service "${name}"`)
		}
		seen.add(name)
	}
	return Object.freeze([...names])
}

/**
 * Class factory base for Pluxum plugins. Injects `this.<service>`, `this.ctx.config`,
 * and `this.ctx.db` with full static type inference without experimental decorators.
 */
function bindService(target: object, name: string, value: unknown): void {
	Object.defineProperty(target, name, {
		value,
		enumerable: true,
		writable: false,
		configurable: false,
	})
}

export function definePlugin<
	const TId extends string,
	const TInject extends ServiceName = never,
	const TOptional extends ServiceName = never,
	const TProvides extends ServiceName | undefined = undefined,
	const TConfig extends ConfigSchema | undefined = undefined,
	const TDatabase extends Record<string, unknown> | undefined = undefined,
>(
	spec: PluginSpec<TId, TInject, TOptional, TProvides, TConfig, TDatabase>,
): PluginConstructor<TId, TInject, TOptional, TProvides, TConfig, TDatabase> {
	assertPluginId(spec.id)
	const inject = validateServiceList(spec.id, 'inject', spec.inject)
	const optional = validateServiceList(spec.id, 'optional', spec.optional)
	for (const name of optional) {
		if (inject.includes(name)) {
			throw new TypeError(`Plugin "${spec.id}" declares "${name}" in both inject and optional`)
		}
	}
	if (
		spec.provides !== undefined &&
		(typeof spec.provides !== 'string' || spec.provides.length === 0)
	) {
		throw new TypeError(`Plugin "${spec.id}" declares an invalid provides service name`)
	}
	const frozenSpec: AnyPluginSpec = Object.freeze({
		id: spec.id,
		inject,
		optional,
		provides: spec.provides,
		config: spec.config,
		database: spec.database,
		sudo: spec.sudo,
	})

	class DefinedPlugin {
		static readonly [PLUGIN_SPEC]: AnyPluginSpec = frozenSpec
		readonly id: TId
		readonly ctx: PluginContext<ResolvedConfig<TConfig>, TDatabase>

		constructor(
			ctx: PluginContext<ResolvedConfig<TConfig>, TDatabase>,
			services: Readonly<Record<string, unknown>>,
		) {
			this.id = spec.id
			this.ctx = ctx
			for (const name of inject) bindService(this, name, services[name])
			for (const name of optional) {
				if (name in services && services[name] !== undefined) {
					bindService(this, name, services[name])
				}
			}
		}

		setup(): PluginSetupReturn<TProvides> {
			throw new Error(`Plugin "${spec.id}" must implement setup()`)
		}
	}

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- constructor exposes mapped InjectedServices fields bound via Object.defineProperty
	return DefinedPlugin as unknown as PluginConstructor<
		TId,
		TInject,
		TOptional,
		TProvides,
		TConfig,
		TDatabase
	>
}

export function isPluxumPluginClass(value: unknown): value is PluxumPluginClass {
	if (typeof value !== 'function' || !(PLUGIN_SPEC in value)) return false
	const spec: unknown = Reflect.get(value, PLUGIN_SPEC)
	return typeof spec === 'object' && spec !== null
}

export function getPluginSpec(ctor: unknown): AnyPluginSpec | undefined {
	if (!isPluxumPluginClass(ctor)) return undefined
	return ctor[PLUGIN_SPEC]
}

export interface PluxumCapabilitiesManifest {
	readonly database?: boolean
	readonly secrets?: boolean
	readonly network?: readonly string[]
	readonly storage?: boolean
	readonly slots?: readonly string[]
	readonly pages?: readonly string[]
	readonly permissions?: readonly string[]
	readonly hooks?: readonly string[]
}

export interface PluxumPackageMetadata {
	readonly id: string
	readonly engine?: string
	readonly title?: Readonly<Record<string, string>>
	readonly category?: string
	readonly inject?: readonly string[]
	readonly optional?: readonly string[]
	readonly provides?: string | null
	readonly capabilities?: PluxumCapabilitiesManifest
	readonly entry?: string
}

export interface PluxumPackageManifest {
	readonly name: string
	readonly version: string
	readonly main?: string
	readonly module?: string
	readonly exports?: Readonly<Record<string, unknown>>
	readonly pluxum: PluxumPackageMetadata
}

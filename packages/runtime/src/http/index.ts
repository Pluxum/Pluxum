import { constants as fsConstants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { serve } from '@hono/node-server'
import {
	definePlugin,
	type HttpIngress,
	type IngressScope,
	type PluxumPluginClass,
} from '@pluxum/sdk'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { getMimeType } from 'hono/utils/mime'
import { createRequestHandler, RouterContextProvider, type ServerBuild } from 'react-router'
import {
	DEFAULT_AUDIT_LOG_LIMIT,
	MAX_AUDIT_LOG_LIMIT,
	serializeAuditLogCsv,
	type AuditLogEntry,
} from '../audit/store.ts'
import { ConfigRevisionConflictError } from '../config/store.ts'
import type { InstalledPlugin, PluginInstallService } from '../installer/service.ts'
import type { SudoMethod } from '../installer/sudo.ts'
import {
	ConfigApplyError,
	SecretReentryRequiredError,
	SecretWriteError,
	type PluginSource,
	type PluxumRuntime,
	type PluginStatus,
	type RegisteredPluginRecord,
	type SecretInput,
} from '../lifecycle/container.ts'
import { runSequential } from '../internal.ts'
import { PLUGIN_EPOCH_HEADER } from './constants.ts'
import { mountModuleLayoutRoutes } from './module-layout.ts'
import {
	isQuarantined,
	mountPluginInstallRoutes,
	serializeInstalledPlugin,
	sudoRequiredResponse,
	type SerializedInstalledPlugin,
} from './plugin-installs.ts'

export { PLUGIN_EPOCH_HEADER }
export type {
	SerializedInstalledPlugin,
	SerializedPluginAlert,
	SerializedPluginReview,
} from './plugin-installs.ts'

declare module '@pluxum/sdk' {
	interface Services {
		ingress: HttpIngress
	}
}

export function createIngressPlugin(ingress: HttpIngress): PluxumPluginClass {
	return class HostIngressPlugin extends definePlugin({
		id: 'host-ingress',
		provides: 'ingress',
	}) {
		setup(): HttpIngress {
			return ingress
		}
	}
}

export interface SerializedPluginSummary {
	readonly id: string
	/** `quarantined`: installed from npm and stopped because the safety list calls it malicious. */
	readonly status: PluginStatus | 'quarantined'
	readonly provides?: string
	/** Services it cannot start without. */
	readonly inject?: readonly string[]
	readonly error?: string
	readonly missingDependencies?: readonly string[]
	/** The host cannot run without it, so it cannot be disabled. */
	readonly protected: boolean
	/** Running plugins that disabling this one would stop, directly or through each other. */
	readonly dependents: readonly string[]
	/** Services it is waiting for. */
	readonly missing: readonly string[]
	readonly version?: string
	readonly source?: PluginSource
	readonly enabled?: boolean
	readonly safeMode?: boolean
	readonly configSchema?: Record<string, unknown>
	readonly configValue?: unknown
	readonly configRevision?: number
	readonly secretKeys?: readonly string[]
	/** Only for plugins installed from npm. */
	readonly installed?: SerializedInstalledPlugin
	/** `false` for an installed plugin that is not in memory: it failed to load, or safe mode is on. */
	readonly loaded?: boolean
}

export interface SerializedAuditEntry {
	readonly id: string
	readonly actorId: string | null
	readonly action: string
	readonly targetType: string
	readonly targetId: string
	readonly detail: Record<string, unknown> | null
	readonly createdAt: string
}

export type OpsActionHandler = (context: { actorId: string | null }) => unknown

export type SudoVerificationResult =
	| { readonly ok: true; readonly method: SudoMethod }
	| { readonly ok: false; readonly status?: number; readonly message: string }

export interface AdminSudoMethodsInfo {
	readonly methods: readonly SudoMethod[]
	readonly oidcLabel?: string | null
}

export type OidcSudoStartResult =
	| { readonly ok: true; readonly url: string }
	| { readonly ok: false; readonly status?: number; readonly message: string }

/** Built-in plugins the host cannot run without; the admin API refuses to disable them. */
export const PROTECTED_PLUGIN_IDS: ReadonlySet<string> = new Set([
	'host-ingress',
	'core',
	'auth',
	'api',
])

/** Upper bound on rows a single CSV audit export returns when no page is requested. */
export const MAX_AUDIT_CSV_EXPORT_ROWS = 5000

const INGRESS_PREFIXES: Readonly<Record<IngressScope, string>> = {
	forum: '/api/forum',
	'well-known': '/.well-known',
	nodeinfo: '/nodeinfo',
	ap: '/ap',
	mcp: '/mcp',
}

/** Whether admin routes can be used at all, and what guards their writes then. */
export type PluxumHttpAdminAccess =
	| {
			/** Without this or `authorizeAdminActor` the runtime admin routes answer 403. */
			readonly authorizeAdmin?: undefined
			readonly authorizeAdminActor?: undefined
			readonly allowsOrigin?: (request: Request) => boolean
	  }
	| {
			/** Decides who may use runtime admin routes. */
			readonly authorizeAdmin?: (request: Request) => boolean | Promise<boolean>
			/** Returns the authenticated admin actor ID (or `null` to deny with 403). Takes precedence over `authorizeAdmin`. */
			readonly authorizeAdminActor?: (request: Request) => string | null | Promise<string | null>
			/**
			 * Whether a write may come from the request's `Origin`; a request without the header
			 * (not a browser) should be allowed. A refused one is answered 403.
			 */
			readonly allowsOrigin: (request: Request) => boolean
	  }

export type CreatePluxumHttpAppOptions = PluxumHttpAppOptions & PluxumHttpAdminAccess

export interface PluxumHttpAppOptions {
	readonly runtime: PluxumRuntime
	/** Enables installing plugins from npm; without it those routes answer 501. */
	readonly installer?: PluginInstallService
	/** Origin of the plugin market whose catalogue admins may search. */
	readonly marketUrl?: string
	readonly pluginAssetDirs?: ReadonlyMap<string, string> | (() => ReadonlyMap<string, string>)
	/** Host routes; they answer wherever no plugin has mounted the scope. */
	readonly configureRoutes?: (app: Hono) => void
	/** Returns the current admin session ID used for sudo status and config or secret changes. */
	readonly getAdminSessionId?: (request: Request) => string | null | Promise<string | null>
	/**
	 * Whether config and secret changes require an active sudo grant: either can point a stored
	 * secret somewhere else. Defaults to `true` (fail closed): without `getAdminSessionId` no session
	 * can hold a grant, so those writes answer 403 `SUDO_REQUIRED`.
	 */
	readonly requireSudoForSecrets?: boolean
	/**
	 * Distinguishes "not signed in" (401) from "signed in but not an admin" (403) on admin routes.
	 * Without it every denial answers 403.
	 */
	readonly isAdminRequestAuthenticated?: (request: Request) => boolean | Promise<boolean>
	/**
	 * Re-authenticates the admin for `POST /api/forum/admin/sudo` (password, passkey or fresh OIDC
	 * login). Without it that route answers 501 and no sudo grant can be obtained over HTTP.
	 */
	readonly verifySudo?: (request: Request, body: unknown) => Promise<SudoVerificationResult>
	/**
	 * Returns which sudo re-authentication methods are available for the signed-in admin
	 * (e.g. `['password']`, `['oidc']`), plus an optional OIDC provider button label.
	 */
	readonly getAdminSudoMethods?: (request: Request) => Promise<AdminSudoMethodsInfo | null>
	/**
	 * Starts an OIDC `prompt=login` / `max_age=0` re-authentication flow for `POST /api/forum/admin/sudo/oidc`.
	 */
	readonly beginOidcSudo?: (
		request: Request,
		returnTo: string | null,
	) => Promise<OidcSudoStartResult>
	/** Optional host-injected ops actions invoked via `POST /api/forum/admin/ops/:action`. */
	readonly opsHandlers?: Readonly<Record<string, OpsActionHandler>>
}

/** Metrics bucket for host ops actions, so slow ones show up in `slowPlugins`. */
const OPS_METRICS_ID = 'host-ops'

/** Bad secret input (unknown kid, empty key) is the caller's fault; anything else is the host's. */
function failedSecretStatus(error: unknown): 400 | 500 {
	return error instanceof TypeError ? 400 : 500
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function serializeAuditEntry(entry: AuditLogEntry): SerializedAuditEntry {
	return {
		id: entry.id,
		actorId: entry.actorId,
		action: entry.action,
		targetType: entry.targetType,
		targetId: entry.targetId,
		detail: entry.detail,
		createdAt: entry.createdAt.toISOString(),
	}
}

async function serializePluginSummary(
	runtime: PluxumRuntime,
	record: RegisteredPluginRecord,
	installed?: InstalledPlugin,
): Promise<SerializedPluginSummary> {
	const [configSnapshot, secretKeys] = await Promise.all([
		runtime.getConfigSnapshot(record.id),
		runtime.listSecretKeys(record.id),
	])
	return {
		id: record.id,
		status: record.status,
		provides: record.spec.provides,
		inject: record.spec.inject,
		error: record.error?.message,
		missingDependencies: record.missingDependencies,
		protected: PROTECTED_PLUGIN_IDS.has(record.id),
		dependents: runtime.requiredDependents(record.id),
		missing: record.missingDependencies ?? [],
		version: record.version,
		source: record.source,
		enabled: record.enabled,
		safeMode: runtime.isSafeMode() && record.source === 'external',
		configSchema: configSnapshot.schema,
		configValue: configSnapshot.value,
		configRevision: configSnapshot.revision,
		secretKeys,
		...(installed ? { installed: serializeInstalledPlugin(installed), loaded: true } : {}),
	}
}

/** An installed plugin the runtime does not hold, so that an admin can still replace or remove it. */
function serializeUnloadedPlugin(
	runtime: PluxumRuntime,
	installed: InstalledPlugin,
): SerializedPluginSummary {
	const { record } = installed
	const safeMode = runtime.isSafeMode()
	return {
		id: record.id,
		status: isQuarantined(installed)
			? 'quarantined'
			: !safeMode && record.status === 'failed'
				? 'failed'
				: 'stopped',
		error: record.error ?? undefined,
		protected: false,
		dependents: [],
		missing: [],
		version: record.version,
		source: 'external',
		enabled: record.enabled,
		safeMode,
		installed: serializeInstalledPlugin(installed),
		loaded: false,
	}
}

function parsePositiveIntParam(raw: string | undefined, fallback: number): number {
	if (raw === undefined || raw.trim() === '') return fallback
	const parsed = Number(raw)
	if (!Number.isFinite(parsed) || parsed < 1) return fallback
	return Math.trunc(parsed)
}

function parseOptionalDateParam(raw: string | undefined): { value?: Date; valid: boolean } {
	if (raw === undefined || raw.trim() === '') return { valid: true }
	const parsed = new Date(raw)
	if (Number.isNaN(parsed.getTime())) return { valid: false }
	return { value: parsed, valid: true }
}

function isConfigValidationError(error: unknown): error is Error {
	if (!(error instanceof Error)) return false
	return (
		error.name === 'ZodError' ||
		(error instanceof TypeError && error.message.startsWith('Invalid plugin configuration:'))
	)
}

async function resolveAdminActor(
	request: Request,
	options: CreatePluxumHttpAppOptions,
): Promise<{ readonly allowed: boolean; readonly actorId: string | null }> {
	if (options.authorizeAdminActor) {
		const actorId = await options.authorizeAdminActor(request)
		if (typeof actorId === 'string' && actorId.length > 0) {
			return { allowed: true, actorId }
		}
		return { allowed: false, actorId: null }
	}
	if (options.authorizeAdmin) {
		const allowed = await options.authorizeAdmin(request)
		return { allowed, actorId: null }
	}
	return { allowed: false, actorId: null }
}

async function hasRequiredSudo(
	request: Request,
	options: CreatePluxumHttpAppOptions,
): Promise<boolean> {
	if (options.requireSudoForSecrets === false) return true
	const sessionId = options.getAdminSessionId ? await options.getAdminSessionId(request) : null
	if (!sessionId) return false
	return options.runtime.getSudo().status(sessionId).active
}

/**
 * Reads one secret write: a non-empty plaintext string, or `{ jwe, kid }` encrypted client-side to
 * `GET /secrets/public-key`. `null` means "leave unchanged" (empty string); a string is the error.
 */
function parseSecretInput(raw: unknown): SecretInput | null | string {
	if (typeof raw === 'string') return raw.length > 0 ? { kind: 'plain', value: raw } : null
	if (isPlainObject(raw)) {
		const { jwe, kid } = raw
		if (typeof jwe === 'string' && jwe.length > 0 && typeof kid === 'string' && kid.length > 0) {
			return { kind: 'jwe', jwe, kid }
		}
	}
	return 'must be a string or { jwe, kid }'
}

function writeSecret(
	runtime: PluxumRuntime,
	id: string,
	key: string,
	input: SecretInput,
	actorId: string | null,
): Promise<void> {
	return input.kind === 'jwe'
		? runtime.setSecretEncrypted(id, key, input.jwe, input.kid, actorId)
		: runtime.setSecret(id, key, input.value, actorId)
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

/**
 * Resolves a request sub-path safely beneath `rootDir`, returning `null` for any traversal attempt.
 */
export function resolveSafeSubPath(rootDir: string, rawRelativePath: string): string | null {
	let decoded: string
	try {
		decoded = decodeURIComponent(rawRelativePath)
	} catch {
		return null
	}
	if (decoded.includes('\0') || decoded.includes('\\')) {
		return null
	}
	const trimmed = decoded.replace(/^\/+/, '')
	if (trimmed === '' || trimmed.split('/').some((segment) => segment === '..' || segment === '.')) {
		return null
	}
	const base = resolve(rootDir)
	const resolvedTarget = resolve(base, trimmed)
	if (resolvedTarget !== base && !resolvedTarget.startsWith(`${base}${sep}`)) {
		return null
	}
	return resolvedTarget
}

function isContainedPath(root: string, target: string): boolean {
	const normalizedRoot = root.endsWith(sep) ? root : `${root}${sep}`
	return target.startsWith(normalizedRoot)
}

/**
 * Verifies that neither the target nor any intermediate segment beneath `rootDir` is a symlink,
 * and confirms `realpath` containment against `realpath(rootDir)`.
 */
async function resolveNonSymlinkFilePath(
	rootDir: string,
	resolvedTarget: string,
): Promise<string | null> {
	const resolvedRoot = resolve(rootDir)
	if (!isContainedPath(resolvedRoot, resolvedTarget)) return null

	const segments = relative(resolvedRoot, resolvedTarget)
		.split(sep)
		.filter((segment) => segment.length > 0)
	if (segments.length === 0) return null

	const checks: Array<{ readonly path: string; readonly isLeaf: boolean }> = []
	let current = resolvedRoot
	for (let i = 0; i < segments.length; i += 1) {
		current = resolve(current, segments[i])
		checks.push({ path: current, isLeaf: i === segments.length - 1 })
	}

	let rejected = false
	await runSequential(checks, async (check) => {
		if (rejected) return
		const entry = await lstat(check.path)
		if (entry.isSymbolicLink()) {
			rejected = true
			return
		}
		if (check.isLeaf ? !entry.isFile() : !entry.isDirectory()) {
			rejected = true
		}
	})
	if (rejected) return null

	const [realRoot, realTarget] = await Promise.all([
		realpath(resolvedRoot),
		realpath(resolvedTarget),
	])
	if (!isContainedPath(realRoot, realTarget)) return null
	return realTarget
}

async function serveResolvedFile(
	rootDir: string,
	filePath: string,
	cacheControl: string,
): Promise<Response | null> {
	try {
		const safePath = await resolveNonSymlinkFilePath(rootDir, filePath)
		if (!safePath) return null
		const handle = await open(safePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
		try {
			const info = await handle.stat()
			if (!info.isFile()) return null
			const body = await handle.readFile()
			return new Response(body, {
				status: 200,
				headers: {
					'content-type': getMimeType(safePath) ?? 'application/octet-stream',
					'cache-control': cacheControl,
				},
			})
		} finally {
			await handle.close()
		}
	} catch {
		return null
	}
}

export async function serveSafeFile(
	rootDir: string,
	rawRelativePath: string,
	cacheControl: string,
): Promise<Response | null> {
	const filePath = resolveSafeSubPath(rootDir, rawRelativePath)
	return filePath ? serveResolvedFile(rootDir, filePath, cacheControl) : null
}

/**
 * Merges build-time `allowedActionOrigins` with runtime origins (e.g. `FORUM_WEB_PUBLIC_ORIGIN`),
 * matching React Router's host-or-wildcard matching expectations.
 */
export function mergeAllowedActionOrigins(
	builtOrigins: readonly string[] | undefined,
	extraOrigins: readonly (string | undefined)[],
): string[] | undefined {
	const merged = new Set<string>(builtOrigins ?? [])
	for (const origin of extraOrigins) {
		const trimmed = origin?.trim()
		if (!trimmed) continue
		const normalized = trimmed.includes('://') ? new URL(trimmed).host : trimmed
		if (normalized) merged.add(normalized)
	}
	return merged.size > 0 ? [...merged] : undefined
}

/**
 * Copies every `Set-Cookie` header cleanly using `Headers.getSetCookie()` without folding.
 */
export function copySetCookies(from: Headers, to: Headers): void {
	for (const cookie of from.getSetCookie()) {
		to.append('set-cookie', cookie)
	}
}

export type InProcessFetchInit = RequestInit & {
	readonly sourceRequest?: Request
}

export type InProcessFetch = (
	input: string | Request,
	init?: InProcessFetchInit,
) => Promise<Response>

/**
 * Creates an in-process Hono request helper (`app.request`) that preserves `cookie`, `origin`,
 * `AbortSignal` cancellation, and multi-value `Set-Cookie` response headers with zero network hop.
 */
export function createInProcessFetch(app: Hono): InProcessFetch {
	return async (input, init = {}) => {
		const { sourceRequest, ...rest } = init
		const headers = new Headers(rest.headers)

		if (sourceRequest) {
			for (const headerName of ['cookie', 'origin'] as const) {
				if (!headers.has(headerName)) {
					const val = sourceRequest.headers.get(headerName)
					if (val !== null) headers.set(headerName, val)
				}
			}
		}

		const signal = rest.signal ?? sourceRequest?.signal
		if (input instanceof Request) {
			const mergedHeaders = new Headers(input.headers)
			headers.forEach((value, key) => {
				mergedHeaders.set(key, value)
			})
			return app.request(
				new Request(input, {
					...rest,
					headers: mergedHeaders,
					signal,
				}),
			)
		}

		const targetUrl =
			input.startsWith('http://') || input.startsWith('https://')
				? input
				: `http://pluxum.internal${input.startsWith('/') ? input : `/${input}`}`
		return app.request(targetUrl, {
			...rest,
			headers,
			signal,
		})
	}
}

/** Stamps `X-Pluxum-Plugin-Epoch` so clients notice plugin installs and reloads. */
function stampEpoch(runtime: PluxumRuntime): MiddlewareHandler {
	return async (c, next) => {
		await next()
		if (c.res.headers.has(PLUGIN_EPOCH_HEADER)) return
		const epoch = String(runtime.getEpoch())
		try {
			c.res.headers.set(PLUGIN_EPOCH_HEADER, epoch)
		} catch (error) {
			if (!(error instanceof TypeError)) throw error
			// Immutable headers (a proxied `fetch` response): copy them.
			c.res = new Response(c.res.body, c.res)
			c.res.headers.set(PLUGIN_EPOCH_HEADER, epoch)
		}
	}
}

/**
 * Creates the Hono HTTP app: the fixed ingress scopes plugins mount, static plugin assets and the
 * admin plugin state.
 */
export function createPluxumHttpApp(options: CreatePluxumHttpAppOptions): {
	readonly app: Hono
	readonly ingress: HttpIngress
} {
	const app = new Hono()
	const mounts = new Map<IngressScope, Parameters<HttpIngress['mount']>[1]>()

	app.use('*', stampEpoch(options.runtime))

	const ingress: HttpIngress = {
		mount(scope, handler) {
			if (!Object.hasOwn(INGRESS_PREFIXES, scope)) {
				throw new TypeError(`Unknown ingress scope "${scope}"`)
			}
			if (mounts.has(scope)) throw new Error(`Ingress scope "${scope}" is already mounted`)
			mounts.set(scope, handler)
			return () => {
				if (mounts.get(scope) === handler) mounts.delete(scope)
			}
		},
	}

	// Runtime admin routes are served here; the rest of `/admin` belongs to the forum API plugin.
	const adminBase = `${INGRESS_PREFIXES.forum}/admin`
	const runtimeAdminPrefixes = [
		`${adminBase}/plugins`,
		`${adminBase}/plugin-reviews`,
		`${adminBase}/plugin-safety`,
		`${adminBase}/plugin-market`,
		`${adminBase}/overview`,
		`${adminBase}/audit`,
		`${adminBase}/ops`,
		`${adminBase}/sudo`,
		`${adminBase}/secrets`,
		`${adminBase}/module-layout`,
	] as const
	const adminActors = new WeakMap<Request, string | null>()
	const adminGuard: MiddlewareHandler = async (c, next) => {
		if (!SAFE_METHODS.has(c.req.method) && options.allowsOrigin?.(c.req.raw) === false) {
			return c.json({ error: { code: 'forbidden', message: 'Cross-site request refused' } }, 403)
		}
		const auth = await resolveAdminActor(c.req.raw, options)
		if (!auth.allowed) {
			if (
				options.isAdminRequestAuthenticated &&
				!(await options.isAdminRequestAuthenticated(c.req.raw))
			) {
				return c.json({ error: { code: 'unauthorized', message: 'Sign in required' } }, 401)
			}
			return c.json({ error: { code: 'forbidden', message: 'Admin only' } }, 403)
		}
		adminActors.set(c.req.raw, auth.actorId)
		return next()
	}
	for (const prefix of runtimeAdminPrefixes) {
		app.use(`${prefix}/*`, adminGuard)
	}

	const listInstalled = async () => (await options.installer?.listInstalled()) ?? []

	const readHealth = async (): Promise<'ok' | 'degraded'> => {
		const summaries = [
			...options.runtime.list(),
			...(await listInstalled())
				.filter(({ record }) => !options.runtime.getState(record.id))
				.map((installed) => serializeUnloadedPlugin(options.runtime, installed)),
		]
		const degraded = summaries.some(
			({ status }) => status === 'failed' || status === 'missing-deps' || status === 'quarantined',
		)
		return degraded ? 'degraded' : 'ok'
	}

	app.get(`${adminBase}/overview`, async (c) => {
		const health = await readHealth()
		const recent = await options.runtime.getAuditStore().list({ limit: 10 })
		return c.json({
			health,
			version: options.runtime.getVersion(),
			epoch: options.runtime.getEpoch(),
			uptimeSeconds: Math.max(0, Math.floor(process.uptime())),
			safeMode: options.runtime.isSafeMode(),
			restartSuggested: options.runtime.isRestartSuggested(),
			eventLoop: options.runtime.getEventLoop().snapshot(),
			slowPlugins: options.runtime.getMetrics().slowPlugins(),
			recentAudit: recent.entries.map(serializeAuditEntry),
			components: options.runtime.getInfrastructureStatus(),
		})
	})

	mountModuleLayoutRoutes(app, { path: `${adminBase}/module-layout`, runtime: options.runtime })

	app.get(`${adminBase}/plugins`, async (c) => {
		const records = options.runtime.list()
		const known = new Set(records.map((record) => record.id))
		const installed = await listInstalled()
		const installedById = new Map(installed.map((entry) => [entry.record.id, entry]))
		const plugins = [
			...(await Promise.all(
				records.map((record) =>
					serializePluginSummary(options.runtime, record, installedById.get(record.id)),
				),
			)),
			...installed
				.filter(({ record }) => !known.has(record.id))
				.map((entry) => serializeUnloadedPlugin(options.runtime, entry)),
		]
		return c.json({
			epoch: options.runtime.getEpoch(),
			safeMode: options.runtime.isSafeMode(),
			restartSuggested: options.runtime.isRestartSuggested(),
			installAvailable: options.installer !== undefined,
			plugins,
		})
	})

	mountPluginInstallRoutes(app, {
		marketUrl: options.marketUrl,
		adminBase,
		runtime: options.runtime,
		installer: options.installer,
		actorOf: (request) => adminActors.get(request) ?? null,
		sessionOf: async (request) => (await options.getAdminSessionId?.(request)) ?? null,
	})

	app.put(`${adminBase}/plugins/:id/config`, async (c) => {
		const id = c.req.param('id')
		if (!options.runtime.getState(id)) {
			return c.json({ error: { code: 'not_found', message: `Unknown plugin "${id}"` } }, 404)
		}

		let body: unknown
		try {
			body = await c.req.json()
		} catch {
			return c.json({ error: { code: 'bad_request', message: 'Invalid JSON body' } }, 400)
		}
		if (!isPlainObject(body)) {
			return c.json(
				{ error: { code: 'bad_request', message: 'Request body must be an object' } },
				400,
			)
		}

		const rawExpectedRevision = body.expectedRevision
		if (
			rawExpectedRevision !== undefined &&
			(typeof rawExpectedRevision !== 'number' ||
				!Number.isInteger(rawExpectedRevision) ||
				rawExpectedRevision < 0)
		) {
			return c.json(
				{
					error: {
						code: 'bad_request',
						message: 'expectedRevision must be a non-negative integer',
					},
				},
				400,
			)
		}

		const rawSecrets = body.secrets
		const secretEntries: Array<readonly [string, SecretInput]> = []
		if (rawSecrets !== undefined) {
			if (!isPlainObject(rawSecrets)) {
				return c.json(
					{ error: { code: 'bad_request', message: 'secrets must be a plain object' } },
					400,
				)
			}
			for (const [key, val] of Object.entries(rawSecrets)) {
				if (!key.trim()) {
					return c.json(
						{ error: { code: 'bad_request', message: 'Secret keys must be non-empty' } },
						400,
					)
				}
				const parsed = parseSecretInput(val)
				if (typeof parsed === 'string') {
					return c.json(
						{ error: { code: 'bad_request', message: `Secret "${key}" ${parsed}` } },
						400,
					)
				}
				if (parsed) secretEntries.push([key, parsed])
			}
		}
		if (body.value === undefined && secretEntries.length === 0) {
			return c.json(
				{ error: { code: 'bad_request', message: 'Nothing to update: give value and/or secrets' } },
				400,
			)
		}

		if (
			(await options.runtime.configNeedsSudo(id, body.value, secretEntries.length)) &&
			!(await hasRequiredSudo(c.req.raw, options))
		) {
			return sudoRequiredResponse(c)
		}

		const actorId = adminActors.get(c.req.raw) ?? null
		try {
			await options.runtime.updateConfig(id, body.value, {
				expectedRevision: rawExpectedRevision,
				actorId,
				secrets: secretEntries,
			})
		} catch (error) {
			if (error instanceof ConfigRevisionConflictError) {
				return c.json(
					{
						error: {
							code: 'revision_conflict',
							message: error.message,
							expectedRevision: error.expectedRevision,
							actualRevision: error.actualRevision,
						},
					},
					409,
				)
			}
			if (error instanceof SecretReentryRequiredError) {
				return c.json(
					{
						error: {
							code: 'SECRET_REENTRY_REQUIRED',
							message: error.message,
							field: error.field,
							secret: error.secret,
						},
					},
					422,
				)
			}
			if (error instanceof SecretWriteError) {
				return c.json(
					{ error: { code: 'secret_write_failed', message: error.message, key: error.key } },
					failedSecretStatus(error.cause),
				)
			}
			if (isConfigValidationError(error)) {
				return c.json({ error: { code: 'validation_error', message: error.message } }, 422)
			}
			if (error instanceof ConfigApplyError) {
				return c.json({ error: { code: 'config_apply_failed', message: error.message } }, 422)
			}
			return c.json({ error: { code: 'config_apply_failed', message: errorMessage(error) } }, 500)
		}

		const [snapshot, secretKeys] = await Promise.all([
			options.runtime.getConfigSnapshot(id),
			options.runtime.listSecretKeys(id),
		])
		return c.json({ ok: true, revision: snapshot.revision, secretKeys })
	})

	app.put(`${adminBase}/plugins/:id/secrets/:key`, async (c) => {
		const id = c.req.param('id')
		const key = c.req.param('key')
		if (!options.runtime.getState(id)) {
			return c.json({ error: { code: 'not_found', message: `Unknown plugin "${id}"` } }, 404)
		}
		if (!key.trim()) {
			return c.json({ error: { code: 'bad_request', message: 'Secret key is required' } }, 400)
		}
		if (!(await hasRequiredSudo(c.req.raw, options))) {
			return sudoRequiredResponse(c)
		}

		let body: unknown
		try {
			body = await c.req.json()
		} catch {
			return c.json({ error: { code: 'bad_request', message: 'Invalid JSON body' } }, 400)
		}
		const input = isPlainObject(body)
			? parseSecretInput(body.jwe === undefined ? body.value : { jwe: body.jwe, kid: body.kid })
			: 'must be an object'
		if (input === null || typeof input === 'string') {
			return c.json(
				{
					error: {
						code: 'bad_request',
						message: 'Body must be { value: non-empty string } or { jwe: string, kid: string }',
					},
				},
				400,
			)
		}

		const actorId = adminActors.get(c.req.raw) ?? null
		try {
			await writeSecret(options.runtime, id, key, input, actorId)
		} catch (error) {
			if (error instanceof ConfigApplyError) {
				return c.json({ error: { code: 'config_apply_failed', message: error.message } }, 422)
			}
			return c.json(
				{ error: { code: 'secret_write_failed', message: errorMessage(error) } },
				failedSecretStatus(error),
			)
		}
		const secretKeys = await options.runtime.listSecretKeys(id)
		return c.json({ ok: true, key, secretKeys })
	})

	app.delete(`${adminBase}/plugins/:id/secrets/:key`, async (c) => {
		const id = c.req.param('id')
		const key = c.req.param('key')
		if (!options.runtime.getState(id)) {
			return c.json({ error: { code: 'not_found', message: `Unknown plugin "${id}"` } }, 404)
		}
		if (!key.trim()) {
			return c.json({ error: { code: 'bad_request', message: 'Secret key is required' } }, 400)
		}
		if (!(await hasRequiredSudo(c.req.raw, options))) {
			return sudoRequiredResponse(c)
		}

		const actorId = adminActors.get(c.req.raw) ?? null
		try {
			await options.runtime.deleteSecret(id, key, actorId)
		} catch (error) {
			return c.json(
				{ error: { code: 'config_apply_failed', message: errorMessage(error) } },
				error instanceof ConfigApplyError ? 422 : 500,
			)
		}
		const secretKeys = await options.runtime.listSecretKeys(id)
		return c.json({ ok: true, key, secretKeys })
	})

	app.post(`${adminBase}/plugins/:id/enable`, async (c) => {
		const id = c.req.param('id')
		if (!options.runtime.getState(id)) {
			return c.json({ error: { code: 'not_found', message: `Unknown plugin "${id}"` } }, 404)
		}
		if (options.runtime.toggleNeedsSudo(id, true) && !(await hasRequiredSudo(c.req.raw, options))) {
			return sudoRequiredResponse(c)
		}
		const actorId = adminActors.get(c.req.raw) ?? null
		const record = await options.runtime.enablePlugin(id, actorId)
		const plugin = await serializePluginSummary(options.runtime, record)
		return c.json({ ok: true, epoch: options.runtime.getEpoch(), plugin })
	})

	app.post(`${adminBase}/plugins/:id/disable`, async (c) => {
		const id = c.req.param('id')
		if (!options.runtime.getState(id)) {
			return c.json({ error: { code: 'not_found', message: `Unknown plugin "${id}"` } }, 404)
		}
		if (PROTECTED_PLUGIN_IDS.has(id)) {
			return c.json(
				{
					error: {
						code: 'protected_plugin',
						message: `Plugin "${id}" is required by the host and cannot be disabled`,
					},
				},
				409,
			)
		}
		if (
			options.runtime.toggleNeedsSudo(id, false) &&
			!(await hasRequiredSudo(c.req.raw, options))
		) {
			return sudoRequiredResponse(c)
		}
		const refusal = await options.runtime.disableRefusal(id)
		if (refusal) return c.json({ error: refusal }, 409)
		const actorId = adminActors.get(c.req.raw) ?? null
		const record = await options.runtime.disablePlugin(id, actorId)
		const plugin = await serializePluginSummary(options.runtime, record)
		return c.json({ ok: true, epoch: options.runtime.getEpoch(), plugin })
	})

	app.get(`${adminBase}/audit`, async (c) => {
		const sinceParsed = parseOptionalDateParam(c.req.query('since'))
		if (!sinceParsed.valid) {
			return c.json({ error: { code: 'bad_request', message: 'Invalid "since" timestamp' } }, 400)
		}
		const untilParsed = parseOptionalDateParam(c.req.query('until'))
		if (!untilParsed.valid) {
			return c.json({ error: { code: 'bad_request', message: 'Invalid "until" timestamp' } }, 400)
		}

		const page = parsePositiveIntParam(c.req.query('page'), 1)
		const rawPageSize = parsePositiveIntParam(c.req.query('pageSize'), DEFAULT_AUDIT_LOG_LIMIT)
		const pageSize = Math.min(MAX_AUDIT_LOG_LIMIT, Math.max(1, rawPageSize))
		const offset = (page - 1) * pageSize
		const format = (c.req.query('format') ?? 'json').toLowerCase()
		const filter = {
			action: c.req.query('action') || undefined,
			targetType: c.req.query('targetType') || undefined,
			targetId: c.req.query('targetId') || undefined,
			actorId: c.req.query('actorId') || undefined,
			since: sinceParsed.value,
			until: untilParsed.value,
		}
		const auditStore = options.runtime.getAuditStore()

		if (format === 'csv') {
			const explicitPage =
				c.req.query('page') !== undefined || c.req.query('pageSize') !== undefined
			let entries: AuditLogEntry[]
			if (explicitPage) {
				entries = [...(await auditStore.list({ ...filter, limit: pageSize, offset })).entries]
			} else {
				// Whole export, fetched in bounded batches up to MAX_AUDIT_CSV_EXPORT_ROWS rows.
				entries = []
				const batchOffsets = Array.from(
					{ length: Math.ceil(MAX_AUDIT_CSV_EXPORT_ROWS / MAX_AUDIT_LOG_LIMIT) },
					(_, index) => index * MAX_AUDIT_LOG_LIMIT,
				)
				let done = false
				await runSequential(batchOffsets, async (batchOffset) => {
					if (done) return
					const limit = Math.min(MAX_AUDIT_LOG_LIMIT, MAX_AUDIT_CSV_EXPORT_ROWS - batchOffset)
					const batch = await auditStore.list({ ...filter, limit, offset: batchOffset })
					entries.push(...batch.entries)
					if (batch.entries.length < limit || batchOffset + limit >= batch.total) done = true
				})
			}
			return new Response(serializeAuditLogCsv(entries), {
				status: 200,
				headers: {
					'content-type': 'text/csv; charset=utf-8',
					'content-disposition': 'attachment; filename="pluxum-audit.csv"',
				},
			})
		}

		const result = await auditStore.list({ ...filter, limit: pageSize, offset })
		return c.json({
			items: result.entries.map(serializeAuditEntry),
			total: result.total,
			page,
			pageSize: result.limit,
		})
	})

	app.get(`${adminBase}/ops`, async (c) => {
		return c.json({
			status: await readHealth(),
			version: options.runtime.getVersion(),
			safeMode: options.runtime.isSafeMode(),
			restartSuggested: options.runtime.isRestartSuggested(),
			components: options.runtime.getInfrastructureStatus(),
			availableActions: Object.keys(options.opsHandlers ?? {}),
		})
	})

	app.post(`${adminBase}/ops/:action`, async (c) => {
		const action = c.req.param('action')
		const handlers = options.opsHandlers
		const handler = handlers && Object.hasOwn(handlers, action) ? handlers[action] : undefined
		if (!handler) {
			return c.json(
				{ error: { code: 'not_found', message: `Unknown ops action "${action}"` } },
				404,
			)
		}
		const actorId = adminActors.get(c.req.raw) ?? null
		try {
			const result = await options.runtime
				.getMetrics()
				.measure(OPS_METRICS_ID, 'action', `ops.${action}`, async () => handler({ actorId }))
			await options.runtime.recordAudit({
				actorId,
				action: `ops.${action}`,
				targetType: 'ops',
				targetId: action,
				detail: { ok: true },
			})
			return c.json({ ok: true, action, result: result ?? null })
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			await options.runtime.recordAudit({
				actorId,
				action: `ops.${action}`,
				targetType: 'ops',
				targetId: action,
				detail: { ok: false, error: message },
			})
			return c.json({ error: { code: 'ops_failed', message } }, 500)
		}
	})

	app.get(`${adminBase}/sudo`, async (c) => {
		const sessionId = options.getAdminSessionId ? await options.getAdminSessionId(c.req.raw) : null
		const status = sessionId
			? options.runtime.getSudo().status(sessionId)
			: { active: false, remainingMs: 0 }
		if (!options.getAdminSudoMethods) {
			return c.json(status)
		}
		const info = await options.getAdminSudoMethods(c.req.raw)
		if (!info) {
			return c.json(status)
		}
		return c.json({
			...status,
			methods: info.methods,
			...(info.oidcLabel === undefined ? {} : { oidcLabel: info.oidcLabel }),
		})
	})

	app.post(`${adminBase}/sudo/oidc`, async (c) => {
		if (!options.beginOidcSudo || !options.getAdminSessionId) {
			return c.json(
				{
					error: {
						code: 'not_implemented',
						message: 'OIDC sudo re-authentication is not configured on this host',
					},
				},
				501,
			)
		}
		const sessionId = await options.getAdminSessionId(c.req.raw)
		if (!sessionId) {
			return c.json(
				{ error: { code: 'unauthorized', message: 'Sudo needs a browser session' } },
				401,
			)
		}
		let body: unknown = null
		try {
			body = await c.req.json()
		} catch {
			body = null
		}
		const returnTo = isPlainObject(body) && typeof body.returnTo === 'string' ? body.returnTo : null
		const result = await options.beginOidcSudo(c.req.raw, returnTo)
		if (!result.ok) {
			const status =
				result.status === 400 || result.status === 401 || result.status === 503
					? result.status
					: 403
			return c.json({ error: { code: 'sudo_oidc_failed', message: result.message } }, status)
		}
		return c.json({ url: result.url })
	})

	app.post(`${adminBase}/sudo`, async (c) => {
		if (!options.verifySudo || !options.getAdminSessionId) {
			return c.json(
				{
					error: {
						code: 'not_implemented',
						message: 'Sudo re-authentication is not configured on this host',
					},
				},
				501,
			)
		}
		const sessionId = await options.getAdminSessionId(c.req.raw)
		if (!sessionId) {
			return c.json(
				{ error: { code: 'unauthorized', message: 'Sudo needs a browser session' } },
				401,
			)
		}
		let body: unknown = null
		try {
			body = await c.req.json()
		} catch {
			body = null
		}
		const result = await options.verifySudo(c.req.raw, body)
		const actorId = adminActors.get(c.req.raw) ?? null
		if (!result.ok) {
			await options.runtime.recordAudit({
				actorId,
				action: 'sudo.denied',
				targetType: 'sudo',
				targetId: actorId ?? 'unknown',
				detail: { message: result.message },
			})
			const status = result.status === 400 || result.status === 429 ? result.status : 403
			return c.json({ error: { code: 'sudo_denied', message: result.message } }, status)
		}
		const granted = options.runtime.getSudo().grant(sessionId, result.method)
		await options.runtime.recordAudit({
			actorId,
			action: 'sudo.grant',
			targetType: 'sudo',
			targetId: actorId ?? 'unknown',
			detail: { method: result.method, expiresAt: granted.expiresAt ?? null },
		})
		return c.json({
			active: granted.active,
			method: granted.method,
			expiresAt: granted.expiresAt,
			remainingMs: granted.remainingMs,
		})
	})

	app.get(`${adminBase}/secrets/public-key`, (c) => {
		const key = options.runtime.getSecretPublicKey()
		if (!key) {
			return c.json(
				{ error: { code: 'not_configured', message: 'No secret keyring is configured' } },
				404,
			)
		}
		return c.json({ kid: key.kid, publicJwk: key.publicJwk })
	})

	// Never handed on to a plugin.
	for (const prefix of runtimeAdminPrefixes) {
		app.all(`${prefix}/*`, (c) => c.notFound())
	}

	app.get('/plugin-assets/:mountId/*', async (c) => {
		const mountId = c.req.param('mountId')
		if (!mountId || mountId.includes('..') || mountId.includes('/') || mountId.includes('\\')) {
			return c.text('Invalid asset mount', 400)
		}
		const dirMap =
			typeof options.pluginAssetDirs === 'function'
				? options.pluginAssetDirs()
				: options.pluginAssetDirs
		const baseDir = dirMap?.get(mountId) ?? options.runtime.getWebAssetDir(mountId)
		if (!baseDir) {
			return c.notFound()
		}
		const rawPath = c.req.path
		const prefix = `/plugin-assets/${encodeURIComponent(mountId)}/`
		const unencodedPrefix = `/plugin-assets/${mountId}/`
		const relPath = rawPath.startsWith(unencodedPrefix)
			? rawPath.slice(unencodedPrefix.length)
			: rawPath.startsWith(prefix)
				? rawPath.slice(prefix.length)
				: ''
		const resolvedPath = relPath ? resolveSafeSubPath(baseDir, relPath) : null
		if (!resolvedPath) {
			return c.text('Invalid asset path', 400)
		}
		const fileResponse = await serveResolvedFile(
			baseDir,
			resolvedPath,
			'public, max-age=31536000, immutable',
		)
		return fileResponse ?? c.notFound()
	})

	for (const [scope, prefix] of Object.entries(INGRESS_PREFIXES)) {
		app.all(`${prefix}/*`, async (c, next) => {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- keys of INGRESS_PREFIXES
			const mounted = mounts.get(scope as IngressScope)
			return mounted ? mounted.fetch(c.req.raw) : next()
		})
	}

	options.configureRoutes?.(app)
	return { app, ingress }
}

export interface CreatePluxumSingleProcessServerOptions {
	readonly httpApp: Hono
	readonly runtime: PluxumRuntime
	readonly getServerBuild: () => Promise<ServerBuild> | ServerBuild
	readonly getLoadContext: (
		c: Context,
		options: { readonly build: ServerBuild; readonly mode: 'development' | 'production' },
	) => RouterContextProvider | Promise<RouterContextProvider>
	readonly extraActionOrigins?: () => readonly (string | undefined)[]
	readonly mode?: 'development' | 'production'
	readonly clientAssetsDir?: string
	readonly publicAssetsDir?: string
	readonly port?: number
	readonly hostname?: string
	readonly listen?: boolean
}

/**
 * Unifies Hono API routes, protocol endpoints, static assets, and React Router 8 SSR
 * inside a single Node process with runtime-merged `allowedActionOrigins` and `RouterContextProvider`.
 */
export async function createPluxumSingleProcessServer(
	options: CreatePluxumSingleProcessServerOptions,
): Promise<Hono> {
	const mode: 'development' | 'production' =
		options.mode ?? (process.env.NODE_ENV === 'production' ? 'production' : 'development')
	const production = mode === 'production'
	const rootApp = new Hono({ strict: false })

	rootApp.use('*', stampEpoch(options.runtime))

	// 1. In production, serve prebuilt immutable client chunks and public files first.
	if (production && options.clientAssetsDir) {
		const assetsDir = options.clientAssetsDir
		rootApp.get('/assets/*', async (c, next) => {
			const relPath = c.req.path.slice('/assets/'.length)
			return (
				(await serveSafeFile(assetsDir, relPath, 'public, max-age=31536000, immutable')) ?? next()
			)
		})
	}
	if (options.publicAssetsDir) {
		const publicDir = options.publicAssetsDir
		rootApp.get('*', async (c, next) => {
			const reqPath = c.req.path
			if (reqPath === '/' || reqPath.startsWith('/api/') || reqPath.startsWith('/plugin-assets/')) {
				return next()
			}
			return (
				(await serveSafeFile(publicDir, reqPath.replace(/^\/+/, ''), 'public, max-age=3600')) ??
				next()
			)
		})
	}

	// 2. Delegate API, admin, plugin assets, and federation endpoints to the Pluxum HTTP Hono app.
	const delegated = [
		'/api',
		'/plugin-assets',
		...Object.values(INGRESS_PREFIXES).filter((p) => !p.startsWith('/api/')),
	]
	for (const prefix of delegated) {
		rootApp.all(`${prefix}/*`, (c) => options.httpApp.fetch(c.req.raw))
	}

	// 3. Fallback all other routes to React Router 8 SSR with dynamically merged allowedActionOrigins.
	const cachedProdBuild = production ? await options.getServerBuild() : null
	let cachedHandlerOriginsKey: string | null = null
	let cachedHandler: ReturnType<typeof createRequestHandler> | null = null

	const resolveRequestHandler = async (): Promise<{
		readonly build: ServerBuild
		readonly handler: ReturnType<typeof createRequestHandler>
	}> => {
		const rawBuild = cachedProdBuild ?? (await options.getServerBuild())
		const builtOrigins = Array.isArray(rawBuild.allowedActionOrigins)
			? rawBuild.allowedActionOrigins
			: undefined
		const allowedOrigins = mergeAllowedActionOrigins(
			builtOrigins,
			options.extraActionOrigins?.() ?? [process.env.FORUM_WEB_PUBLIC_ORIGIN],
		)
		const buildWithOrigins: ServerBuild = {
			...rawBuild,
			allowedActionOrigins: allowedOrigins,
		}
		if (!production) {
			return {
				build: buildWithOrigins,
				handler: createRequestHandler(buildWithOrigins, mode),
			}
		}
		const originsKey = allowedOrigins?.join('\0') ?? ''
		if (cachedHandler === null || cachedHandlerOriginsKey !== originsKey) {
			cachedHandlerOriginsKey = originsKey
			cachedHandler = createRequestHandler(buildWithOrigins, mode)
		}
		return {
			build: buildWithOrigins,
			handler: cachedHandler,
		}
	}

	rootApp.all('*', async (c) => {
		const { build, handler } = await resolveRequestHandler()
		const loadContext = await options.getLoadContext(c, { build, mode })
		return handler(c.req.raw, loadContext)
	})

	const shouldListen =
		options.listen ??
		(production &&
			process.env.IS_RR_BUILD_REQUEST !== 'yes' &&
			process.env.PLUXUM_NO_LISTEN !== '1')

	if (shouldListen) {
		const port = options.port ?? Number(process.env.PORT ?? 3000)
		const server = serve({
			fetch: rootApp.fetch,
			port,
			hostname: options.hostname ?? '127.0.0.1',
		})
		if ('keepAliveTimeout' in server) {
			server.keepAliveTimeout = 65_000
		}
		if ('headersTimeout' in server) {
			server.headersTimeout = 66_000
		}
		if ('requestTimeout' in server) {
			server.requestTimeout = 0
		}
	}

	return rootApp
}

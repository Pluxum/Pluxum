import { readFile, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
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
import type { PluxumRuntime, PluginStatus } from '../lifecycle/container.ts'
import { PLUGIN_EPOCH_HEADER } from './constants.ts'

export { PLUGIN_EPOCH_HEADER }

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
	readonly status: PluginStatus
	readonly provides?: string
	readonly error?: string
	readonly missingDependencies?: readonly string[]
}

const INGRESS_PREFIXES: Readonly<Record<IngressScope, string>> = {
	forum: '/api/forum',
	'well-known': '/.well-known',
	nodeinfo: '/nodeinfo',
	ap: '/ap',
	mcp: '/mcp',
}

export interface CreatePluxumHttpAppOptions {
	readonly runtime: PluxumRuntime
	readonly pluginAssetDirs?: ReadonlyMap<string, string> | (() => ReadonlyMap<string, string>)
	/** Host routes; they answer wherever no plugin has mounted the scope. */
	readonly configureRoutes?: (app: Hono) => void
	/** Decides who may use `/api/forum/admin/plugins*`. Without it those routes answer 403. */
	readonly authorizeAdmin?: (request: Request) => boolean | Promise<boolean>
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

async function serveResolvedFile(filePath: string, cacheControl: string): Promise<Response | null> {
	try {
		const info = await stat(filePath)
		if (!info.isFile()) return null
		const body = await readFile(filePath)
		return new Response(body, {
			status: 200,
			headers: {
				'content-type': getMimeType(filePath) ?? 'application/octet-stream',
				'cache-control': cacheControl,
			},
		})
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
	return filePath ? serveResolvedFile(filePath, cacheControl) : null
}

function normalizeOriginEntry(raw: string): string {
	const trimmed = raw.trim()
	if (trimmed === '') return ''
	if (trimmed.includes('://')) {
		return new URL(trimmed).host
	}
	return trimmed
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
		if (!origin) continue
		const trimmed = origin.trim()
		if (!trimmed) continue
		const normalized = normalizeOriginEntry(trimmed)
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

	// Runtime state (plugins) is served here; the rest of `/admin` belongs to the forum API plugin.
	const runtimeAdmin = `${INGRESS_PREFIXES.forum}/admin/plugins`
	app.use(`${runtimeAdmin}/*`, async (c, next) => {
		const allowed = options.authorizeAdmin ? await options.authorizeAdmin(c.req.raw) : false
		if (!allowed) {
			return c.json({ error: { code: 'forbidden', message: 'Admin only' } }, 403)
		}
		return next()
	})

	app.get(runtimeAdmin, (c) => {
		const plugins: SerializedPluginSummary[] = options.runtime.list().map((record) => ({
			id: record.id,
			status: record.status,
			provides: record.spec.provides,
			error: record.error?.message,
			missingDependencies: record.missingDependencies,
		}))
		return c.json({
			epoch: options.runtime.getEpoch(),
			plugins,
		})
	})
	// Never handed on to a plugin.
	app.all(`${runtimeAdmin}/*`, (c) => c.notFound())

	app.get('/plugin-assets/:mountId/*', async (c) => {
		const mountId = c.req.param('mountId')
		if (!mountId || mountId.includes('..') || mountId.includes('/') || mountId.includes('\\')) {
			return c.text('Invalid asset mount', 400)
		}
		const dirMap =
			typeof options.pluginAssetDirs === 'function'
				? options.pluginAssetDirs()
				: options.pluginAssetDirs
		const baseDir = dirMap?.get(mountId)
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

function isReactRouterBuildRequest(): boolean {
	return process.env.IS_RR_BUILD_REQUEST === 'yes'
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
			const res = await serveSafeFile(assetsDir, relPath, 'public, max-age=31536000, immutable')
			if (res) return res
			await next()
			return undefined
		})
	}
	if (options.publicAssetsDir) {
		const publicDir = options.publicAssetsDir
		rootApp.get('*', async (c, next) => {
			const reqPath = c.req.path
			if (reqPath === '/' || reqPath.startsWith('/api/') || reqPath.startsWith('/plugin-assets/')) {
				await next()
				return undefined
			}
			const relPath = reqPath.replace(/^\/+/, '')
			const res = await serveSafeFile(publicDir, relPath, 'public, max-age=3600')
			if (res) return res
			await next()
			return undefined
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
		if (!production || cachedProdBuild === null) {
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
		(production && !isReactRouterBuildRequest() && process.env.PLUXUM_NO_LISTEN !== '1')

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

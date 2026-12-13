import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { serve } from '@hono/node-server'
import { sValidator } from '@hono/standard-validator'
import { definePlugin, type HttpIngress, type PluxumPluginClass } from '@pluxum/sdk'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { Hono, type Context } from 'hono'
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

export type RawHandlerScope = 'well-known' | 'nodeinfo' | 'ap' | 'mcp'
export type ActionMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface RegisteredActionContext<TInput = unknown> {
	readonly hono: Context
	readonly input: TInput
	readonly signal: AbortSignal
}

export interface PluginActionSpec<
	TInput extends StandardSchemaV1 | undefined = StandardSchemaV1 | undefined,
> {
	readonly method?: ActionMethod
	readonly input?: TInput
}

type SchemaInput<T> = T extends StandardSchemaV1 ? StandardSchemaV1.InferInput<T> : undefined

export interface PluginHttpRegistry {
	registerAction<TInput extends StandardSchemaV1 | undefined = undefined>(
		pluginId: string,
		action: string,
		spec: PluginActionSpec<TInput>,
		handler: (ctx: RegisteredActionContext<SchemaInput<TInput>>) => unknown,
	): () => void
	registerRawHandler(
		scope: RawHandlerScope,
		subPath: string,
		handler: (c: Context) => Response | Promise<Response>,
	): () => void
}

export interface SerializedPluginSummary {
	readonly id: string
	readonly status: PluginStatus
	readonly provides?: string
	readonly error?: string
	readonly missingDependencies?: readonly string[]
}

export interface CreatePluxumHttpAppOptions {
	readonly runtime: PluxumRuntime
	readonly apiPrefix?: string
	readonly pluginAssetDirs?: ReadonlyMap<string, string> | (() => ReadonlyMap<string, string>)
	readonly configureRoutes?: (app: Hono, registry: PluginHttpRegistry) => void
	/** Decides who may use `<apiPrefix>/admin/plugins*`. Without it those routes answer 403. */
	readonly authorizeAdmin?: (request: Request) => boolean | Promise<boolean>
}

const MIME_TYPES: Readonly<Record<string, string>> = {
	'.js': 'application/javascript; charset=utf-8',
	'.mjs': 'application/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.webmanifest': 'application/manifest+json; charset=utf-8',
	'.map': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.html': 'text/html; charset=utf-8',
}

function contentTypeFor(filePath: string): string {
	return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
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

export async function serveSafeFile(
	rootDir: string,
	rawRelativePath: string,
	cacheControl: string,
): Promise<Response | null> {
	const filePath = resolveSafeSubPath(rootDir, rawRelativePath)
	if (!filePath) return null
	try {
		const info = await stat(filePath)
		if (!info.isFile()) return null
		const body = await readFile(filePath)
		return new Response(body, {
			status: 200,
			headers: {
				'content-type': contentTypeFor(filePath),
				'cache-control': cacheControl,
			},
		})
	} catch {
		return null
	}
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

interface StoredActionEntry {
	readonly execute: (c: Context) => Promise<Response>
}

function rawRouteKey(scope: RawHandlerScope, subPath: string): string {
	const cleaned = subPath.replace(/^\/+/, '')
	return `${scope}:${cleaned}`
}

async function runActionWithValidation<TInput extends StandardSchemaV1 | undefined>(
	c: Context,
	method: ActionMethod,
	spec: PluginActionSpec<TInput>,
	handler: (ctx: RegisteredActionContext<SchemaInput<TInput>>) => unknown,
): Promise<Response> {
	let validatedInput: SchemaInput<TInput>
	if (spec.input) {
		const target = method === 'GET' || method === 'DELETE' ? 'query' : 'json'
		const validator = sValidator(
			target,
			spec.input,
			(result, validatorCtx): Response | undefined => {
				if (!result.success) {
					return validatorCtx.json(
						{ error: { code: 'invalid', message: 'Validation failed', issues: result.error } },
						400,
					)
				}
				return undefined
			},
		)
		let validationPassed = false
		const validatorResult = await Promise.resolve(
			validator(c, async () => {
				validationPassed = true
			}),
		)
		if (!validationPassed) {
			if (validatorResult instanceof Response) return validatorResult
			return c.json({ error: { code: 'invalid', message: 'Validation failed' } }, 400)
		}
		const validSource = target === 'query' ? c.req.query() : await c.req.json().catch(() => ({}))
		const checked = await spec.input['~standard'].validate(validSource)
		if (checked.issues) {
			return c.json(
				{ error: { code: 'invalid', message: 'Validation failed', issues: checked.issues } },
				400,
			)
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- validated by Standard Schema above
		validatedInput = checked.value as SchemaInput<TInput>
	} else {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- no input schema declared
		validatedInput = undefined as SchemaInput<TInput>
	}

	const result = await handler({
		hono: c,
		input: validatedInput,
		signal: c.req.raw.signal,
	})
	if (result instanceof Response) return result
	return c.json(result)
}

/**
 * Creates the core Hono HTTP app for Pluxum plugin actions, protocol endpoints, static plugin assets,
 * and admin plugin state, stamping `X-Pluxum-Plugin-Epoch` on every response.
 */
export function createPluxumHttpApp(options: CreatePluxumHttpAppOptions): {
	readonly app: Hono
	readonly registry: PluginHttpRegistry
	readonly ingress: HttpIngress
} {
	const app = new Hono()
	const apiPrefix = (options.apiPrefix ?? '/api/forum').replace(/\/+$/, '')
	const actions = new Map<string, StoredActionEntry>()
	const rawHandlers = new Map<string, (c: Context) => Response | Promise<Response>>()
	interface MountedIngress {
		readonly prefix: string
		readonly handler: { fetch(request: Request): Response | Promise<Response> }
	}
	const mounts: MountedIngress[] = []

	app.use('*', async (c, next) => {
		await next()
		const epochValue = String(options.runtime.getEpoch())
		if (c.res.headers.has(PLUGIN_EPOCH_HEADER)) return
		try {
			c.res.headers.set(PLUGIN_EPOCH_HEADER, epochValue)
		} catch (error) {
			if (!(error instanceof TypeError)) throw error
			const headers = new Headers(c.res.headers)
			headers.set(PLUGIN_EPOCH_HEADER, epochValue)
			c.res = new Response(c.res.body, {
				status: c.res.status,
				statusText: c.res.statusText,
				headers,
			})
		}
	})

	const ingress: HttpIngress = {
		mount(prefix, handler) {
			const normalized = prefix === '/' ? '/' : prefix.replace(/\/+$/, '')
			const entry: MountedIngress = { prefix: normalized, handler }
			mounts.push(entry)
			mounts.sort((a, b) => b.prefix.length - a.prefix.length)
			return () => {
				const idx = mounts.indexOf(entry)
				if (idx !== -1) mounts.splice(idx, 1)
			}
		},
	}

	const registry: PluginHttpRegistry = {
		registerAction(pluginId, action, spec, handler) {
			const method = spec.method ?? 'GET'
			const key = `${method}:${pluginId}/${action}`
			const entry: StoredActionEntry = {
				execute: (c) => runActionWithValidation(c, method, spec, handler),
			}
			actions.set(key, entry)
			return () => {
				if (actions.get(key) === entry) {
					actions.delete(key)
				}
			}
		},
		registerRawHandler(scope, subPath, handler) {
			const key = rawRouteKey(scope, subPath)
			rawHandlers.set(key, handler)
			return () => {
				if (rawHandlers.get(key) === handler) {
					rawHandlers.delete(key)
				}
			}
		},
	}

	// Runtime state (plugins) is served here; the rest of `/admin` belongs to the forum API plugin.
	const runtimeAdmin = `${apiPrefix}/admin/plugins`
	app.use(`${runtimeAdmin}/*`, async (c, next) => {
		const allowed = options.authorizeAdmin ? await options.authorizeAdmin(c.req.raw) : false
		if (!allowed) {
			return c.json({ error: { code: 'forbidden', message: 'Admin only' } }, 403)
		}
		return next()
	})

	app.get(`${apiPrefix}/admin/plugins`, (c) => {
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
		if (!relPath || !resolveSafeSubPath(baseDir, relPath)) {
			return c.text('Invalid asset path', 400)
		}
		const fileResponse = await serveSafeFile(
			baseDir,
			relPath,
			'public, max-age=31536000, immutable',
		)
		if (!fileResponse) {
			return c.notFound()
		}
		return fileResponse
	})

	app.use('*', async (c, next) => {
		const reqPath = c.req.path
		if (
			reqPath === runtimeAdmin ||
			reqPath.startsWith(`${runtimeAdmin}/`) ||
			reqPath.startsWith('/plugin-assets/')
		) {
			await next()
			return
		}
		const match = mounts.find(
			(entry) =>
				entry.prefix === '/' || reqPath === entry.prefix || reqPath.startsWith(`${entry.prefix}/`),
		)
		if (match) {
			c.res = await match.handler.fetch(c.req.raw)
			return
		}
		await next()
	})

	app.all(`${apiPrefix}/ext/:pluginId/:action`, async (c) => {
		const pluginId = c.req.param('pluginId')
		const action = c.req.param('action')
		const method = c.req.method.toUpperCase()
		const entry = actions.get(`${method}:${pluginId}/${action}`)
		if (!entry) {
			return c.json({ error: { code: 'not_found', message: 'Plugin action not found' } }, 404)
		}
		return entry.execute(c)
	})

	const mountRawScope = (scope: RawHandlerScope, mountPrefix: string) => {
		app.all(`${mountPrefix}/*`, async (c) => {
			const subPath = c.req.path.slice(mountPrefix.length).replace(/^\/+/, '')
			const handler = rawHandlers.get(rawRouteKey(scope, subPath))
			if (!handler) {
				return c.notFound()
			}
			return handler(c)
		})
	}
	mountRawScope('well-known', '/.well-known')
	mountRawScope('nodeinfo', '/nodeinfo')
	mountRawScope('ap', '/ap')
	mountRawScope('mcp', '/mcp')

	options.configureRoutes?.(app, registry)
	return { app, registry, ingress }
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

	rootApp.use('*', async (c, next) => {
		await next()
		const epochValue = String(options.runtime.getEpoch())
		if (c.res.headers.has(PLUGIN_EPOCH_HEADER)) return
		try {
			c.res.headers.set(PLUGIN_EPOCH_HEADER, epochValue)
		} catch (error) {
			if (!(error instanceof TypeError)) throw error
			const headers = new Headers(c.res.headers)
			headers.set(PLUGIN_EPOCH_HEADER, epochValue)
			c.res = new Response(c.res.body, {
				status: c.res.status,
				statusText: c.res.statusText,
				headers,
			})
		}
	})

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
	rootApp.all('/api/*', (c) => options.httpApp.fetch(c.req.raw))
	rootApp.all('/plugin-assets/*', (c) => options.httpApp.fetch(c.req.raw))
	rootApp.all('/.well-known/*', (c) => options.httpApp.fetch(c.req.raw))
	rootApp.all('/nodeinfo/*', (c) => options.httpApp.fetch(c.req.raw))
	rootApp.all('/ap/*', (c) => options.httpApp.fetch(c.req.raw))
	rootApp.all('/mcp/*', (c) => options.httpApp.fetch(c.req.raw))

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

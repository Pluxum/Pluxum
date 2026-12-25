import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { errorDetail, localeFromHeaders, pickLocalizedString } from '@pluxum/domain'
import {
	ACTIVITYPUB_MIGRATIONS_DIR,
	AGENTS_MIGRATIONS_DIR,
	ForumActivityPubPlugin,
	ForumAgentsPlugin,
} from '@pluxum/integrations'
import {
	ACCOUNTS_MIGRATIONS_DIR,
	CORE_MIGRATIONS_DIR,
	ForumAccountsPlugin,
	ForumApiPlugin,
	ForumAuthPlugin,
	ForumCachePlugin,
	ForumCorePlugin,
	ForumFooterPlugin,
	ForumMarkdownPlugin,
	type ForumAuth,
} from '@pluxum/core'
import {
	FOLLOWS_MIGRATIONS_DIR,
	ForumFollowsPlugin,
	ForumMessagesPlugin,
	ForumPresencePlugin,
	MESSAGES_MIGRATIONS_DIR,
} from '@pluxum/social'
import { ForumSearchPlugin, SEARCH_MIGRATIONS_DIR } from '@pluxum/search'
import {
	ATTACHMENTS_MIGRATIONS_DIR,
	ForumAttachmentsPlugin,
	ForumOgPlugin,
	OG_WORKER_FILE,
} from '@pluxum/media'
import { ForumMarketPlugin, MARKET_MIGRATIONS_DIR } from '@pluxum/market'
import {
	ANNOTATIONS_MIGRATIONS_DIR,
	BOUNTY_MIGRATIONS_DIR,
	COLLECTIONS_MIGRATIONS_DIR,
	FORKS_MIGRATIONS_DIR,
	ForumAnnotationsPlugin,
	ForumBountyPlugin,
	ForumCollectionsPlugin,
	ForumForksPlugin,
	ForumPostsPlugin,
	ForumQuotesPlugin,
	ForumTagsPlugin,
	ForumWeatherPlugin,
	POSTS_MIGRATIONS_DIR,
	QUOTES_MIGRATIONS_DIR,
	TAGS_MIGRATIONS_DIR,
} from '@pluxum/posts'
import {
	ForumModerationPlugin,
	ForumRatesPlugin,
	ForumTrustPlugin,
	MODERATION_MIGRATIONS_DIR,
	TRUST_MIGRATIONS_DIR,
} from '@pluxum/moderation'
import { ForumModesPlugin, MODES_MIGRATIONS_DIR } from '@pluxum/modes'
import {
	DIGEST_MIGRATIONS_DIR,
	ForumDigestPlugin,
	ForumMailPlugin,
	ForumNotificationsPlugin,
	ForumPushPlugin,
	MAIL_MIGRATIONS_DIR,
	NOTIFICATIONS_MIGRATIONS_DIR,
	PUSH_MIGRATIONS_DIR,
} from '@pluxum/notifications'
import {
	createPgRuntimeDatabase,
	createPgliteRuntimeDatabase,
	loadOrCreateKeyringFile,
	parseRedisConnectionsEnv,
	parseSafetyListEnv,
	PgConfigStore,
	PgSecretStore,
	PluginInstallService,
	PluxumRuntime,
	registerSharedModuleHooks,
	resolveRuntimeStorage,
	resolveSharedModulesWith,
	RuntimeRedisManager,
	RuntimeWorkersManager,
	type RuntimeDatabase,
} from '@pluxum/runtime'
import {
	createInProcessFetch,
	createIngressPlugin,
	createPluxumHttpApp,
	createPluxumSingleProcessServer,
} from '@pluxum/runtime/http'
import { getOrCreateDevSingleton } from '@pluxum/runtime/vite'
import type { ImportMapData } from '@pluxum/runtime/web'
import { BACKEND_SHARED_MODULES, FRONTEND_SHARED_MODULES } from '@pluxum/sdk'
import { isWebPluginModule } from '@pluxum/sdk/web'
import type { Hono } from 'hono'
import { RouterContextProvider } from 'react-router'
import { setInProcessApiFetch } from './lib/forum-api.server'
import { setInstalledPluginMessages } from './lib/installed-plugins.server'
import { clientMarketUrl, marketEdition } from './lib/market.server'
import type { HostRoutes } from './lib/page-conflicts.server'
import { setInstalledWebPlugins } from './lib/web-plugins'
import { pluxumServerContext } from './server-context'

function installHostSharedHooks(): void {
	getOrCreateDevSingleton('pluxum-web:sharedHooks', () => {
		const specifiers = [
			...new Set([
				...BACKEND_SHARED_MODULES,
				...FRONTEND_SHARED_MODULES,
				'react-dom/client',
				'react-dom/server',
			]),
		]
		return registerSharedModuleHooks({
			resolutions: resolveSharedModulesWith(
				(specifier) => import.meta.resolve(specifier),
				specifiers,
			),
		})
	})
}

installHostSharedHooks()

function resolveClientBuildDir(): string | undefined {
	const currentDir = dirname(fileURLToPath(import.meta.url))
	const candidates = [
		resolve(currentDir, '../client'),
		resolve(currentDir, '../../client'),
		resolve(process.cwd(), 'build/client'),
	]
	return candidates.find((candidate) => existsSync(resolve(candidate, 'assets')))
}

function resolvePublicDir(production: boolean, clientDir: string | undefined): string | undefined {
	if (production && clientDir) return clientDir
	const candidates = [
		resolve(dirname(fileURLToPath(import.meta.url)), '../../public'),
		resolve(process.cwd(), 'public'),
	]
	return candidates.find((candidate) => existsSync(candidate))
}

/** The import map the client build wrote for its shared modules. */
function readImportMap(clientDir: string): ImportMapData {
	return JSON.parse(readFileSync(resolve(clientDir, 'pluxum-importmap.json'), 'utf8'))
}

/** Imports the server build of an installed plugin's frontend. */
async function importWebModule(url: string): Promise<unknown> {
	const module: unknown = await import(/* @vite-ignore */ url)
	if (!isWebPluginModule(module)) {
		throw new TypeError('The plugin frontend must export `webPlugins` (see defineWebPlugins)')
	}
	return module
}

function resolveRedisManager(): RuntimeRedisManager | undefined {
	const connections = parseRedisConnectionsEnv(process.env.REDIS_CONNECTIONS)
	if (connections.length > 0) {
		return new RuntimeRedisManager(connections)
	}
	const singleUrl = process.env.REDIS_URL?.trim()
	if (!singleUrl) return undefined
	return new RuntimeRedisManager([
		{ id: 'default', url: singleUrl },
		{ id: 'session', url: singleUrl },
	])
}

function resolveStorageManager(
	dataDir: string,
	db: RuntimeDatabase,
	keyring: Awaited<ReturnType<typeof loadOrCreateKeyringFile>>,
) {
	return resolveRuntimeStorage({
		dataDir,
		env: process.env,
		configStore: new PgConfigStore(db),
		secretStore: new PgSecretStore(db, keyring),
	}).then((resolved) => resolved.manager)
}

/** Seeds auth config on first boot only; afterwards `pluxum.config` is the source of truth. */
function readAuthBootstrapConfig(): Record<string, unknown> | undefined {
	const publicOrigin =
		process.env.FORUM_PUBLIC_ORIGIN?.trim() || process.env.FORUM_WEB_PUBLIC_ORIGIN?.trim()
	const adminSubjectsRaw = process.env.FORUM_ADMIN_SUBJECTS?.trim()
	const testLoginTokenSha256 = process.env.FORUM_TEST_LOGIN_TOKEN_SHA256?.trim()
	const out: Record<string, unknown> = {}
	if (publicOrigin) out.publicOrigin = publicOrigin
	if (adminSubjectsRaw) {
		out.adminSubjects = adminSubjectsRaw
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean)
	}
	if (testLoginTokenSha256) out.testLoginTokenSha256 = testLoginTokenSha256
	return Object.keys(out).length > 0 ? out : undefined
}

/** Session cookie names written by the core auth plugin (`__Host-` over HTTPS, plain in dev). */
const SESSION_COOKIE_NAMES = ['__Host-forum_session', 'forum_session'] as const

function readSessionCookie(request: Request): string | null {
	const found = new Map<string, string>()
	for (const part of (request.headers.get('cookie') ?? '').split(';')) {
		const separator = part.indexOf('=')
		if (separator <= 0) continue
		const name = part.slice(0, separator).trim()
		const value = part.slice(separator + 1).trim()
		if (value && !found.has(name)) found.set(name, value)
	}
	for (const name of SESSION_COOKIE_NAMES) {
		const value = found.get(name)
		if (value) return value
	}
	return null
}

/**
 * Sudo grants are keyed by a SHA-256 of the user and their browser session cookie, so the raw session
 * secret is never held as a key in memory and a grant dies with its session. Bearer-token requests have
 * no cookie, so they can never hold sudo.
 */
function adminSessionKey(userId: string, request: Request): string | null {
	const cookie = readSessionCookie(request)
	if (!cookie) return null
	return createHash('sha256').update(`pluxum-sudo\0${userId}\0${cookie}`).digest('base64url')
}

interface HostBootState {
	readonly rootApp: Hono
}

async function hostRoutes(): Promise<HostRoutes> {
	return (await import('virtual:react-router/server-build')).routes
}

async function bootWebHost(): Promise<HostBootState> {
	const production = process.env.NODE_ENV === 'production'
	const clientDir = production ? resolveClientBuildDir() : undefined
	const publicDir = resolvePublicDir(production, clientDir)

	if (process.env.IS_RR_BUILD_REQUEST === 'yes') {
		const runtime = new PluxumRuntime()
		const { app: httpApp } = createPluxumHttpApp({ runtime })
		const apiFetch = createInProcessFetch(httpApp)
		const rootApp = await createPluxumSingleProcessServer({
			httpApp,
			runtime,
			listen: false,
			getServerBuild: () => import('virtual:react-router/server-build'),
			getLoadContext: () => {
				const ctx = new RouterContextProvider()
				ctx.set(pluxumServerContext, {
					apiFetch,
					runtime,
					epoch: 0,
					importMap: null,
					hostRoutes,
				})
				return ctx
			},
		})
		return { rootApp }
	}

	const dataDir = resolve(
		process.env.PLUXUM_DATA_DIR?.trim() || resolve(process.cwd(), '.pluxum-data'),
	)
	const db: RuntimeDatabase = await getOrCreateDevSingleton('pluxum-web:db', async () => {
		const dbUrl = process.env.DATABASE_URL?.trim()
		if (dbUrl) {
			return createPgRuntimeDatabase(dbUrl)
		}
		// An empty embedded database would boot a blank forum in place of the real one.
		if (production) {
			throw new Error('DATABASE_URL is required in production')
		}
		const { PGlite } = await import('@electric-sql/pglite')
		const pgliteDir = process.env.PLUXUM_PGLITE_DIR?.trim() || resolve(dataDir, 'pgdata')
		mkdirSync(pgliteDir, { recursive: true })
		return createPgliteRuntimeDatabase(new PGlite(pgliteDir))
	})
	const redis = getOrCreateDevSingleton('pluxum-web:redis', () => resolveRedisManager())
	if (redis) {
		await redis.connect()
	}
	const keyring = await loadOrCreateKeyringFile(
		process.env.PLUXUM_SECRET_KEY_FILE?.trim() || resolve(dataDir, 'secret-keyring.json'),
		{ db },
	)
	const storage = await getOrCreateDevSingleton('pluxum-web:storage', () =>
		resolveStorageManager(dataDir, db, keyring),
	)
	const workers = getOrCreateDevSingleton(
		'pluxum-web:workers',
		() => new RuntimeWorkersManager({ entries: { og: OG_WORKER_FILE } }),
	)

	const runtime = getOrCreateDevSingleton(
		'pluxum-web:runtime',
		() => new PluxumRuntime({ db, keyring, redis, storage, workers, importWebModule }),
	)

	const authenticatedUserId = async (request: Request): Promise<string | null> => {
		const auth = runtime.getService('auth')
		if (!auth) return null
		const authentication = await auth.authenticate(request)
		return authentication.status === 'authenticated' ? authentication.userId : null
	}

	// Bind the OIDC re-auth completion handler to the active auth service (re-binding automatically
	// if the auth plugin is restarted).
	let boundAuth: ForumAuth | undefined
	const bindReauthHandler = () => {
		const auth = runtime.getService('auth')
		if (!auth || auth === boundAuth) return
		boundAuth = auth
		auth.registerReauthHandler(async (event) => {
			if (!event.ok) {
				await runtime.recordAudit({
					actorId: event.userId,
					action: 'sudo.denied',
					targetType: 'sudo',
					targetId: event.userId,
					detail: { method: event.method, reason: event.reason },
				})
				return { ok: false, reason: 'denied' }
			}
			const sessionId = adminSessionKey(event.userId, event.request)
			if (!sessionId) return { ok: false, reason: 'unauthorized' }
			const forum = runtime.getService('forum')
			if (!forum || !forum.can(await forum.principalOf(event.userId), 'admin.access')) {
				await runtime.recordAudit({
					actorId: event.userId,
					action: 'sudo.denied',
					targetType: 'sudo',
					targetId: event.userId,
					detail: { method: event.method, reason: 'forbidden' },
				})
				return { ok: false, reason: 'forbidden' }
			}
			const granted = runtime.getSudo().grant(sessionId, event.method)
			await runtime.recordAudit({
				actorId: event.userId,
				action: 'sudo.grant',
				targetType: 'sudo',
				targetId: event.userId,
				detail: {
					method: event.method,
					authTime: event.authTime ?? null,
					expiresAt: granted.expiresAt ?? null,
				},
			})
			return { ok: true }
		})
	}

	const installer = getOrCreateDevSingleton(
		'pluxum-web:installer',
		() =>
			new PluginInstallService({
				runtime,
				pluginsDir: resolve(dataDir, 'plugins'),
				registry: process.env.PLUXUM_NPM_REGISTRY?.trim() || undefined,
				safetyList: parseSafetyListEnv(process.env),
			}),
	)

	const { app: httpApp, ingress } = createPluxumHttpApp({
		runtime,
		installer,
		marketUrl: clientMarketUrl(),
		// Config and secret writes need a live sudo grant on the caller's own browser session.
		requireSudoForSecrets: true,
		// The same rule as for forum writes; without auth only requests without an Origin pass.
		allowsOrigin: (request) =>
			runtime.getService('auth')?.allowsOrigin(request) ?? !request.headers.has('origin'),
		getAdminSessionId: async (request) => {
			const userId = await authenticatedUserId(request)
			return userId ? adminSessionKey(userId, request) : null
		},
		isAdminRequestAuthenticated: async (request) => (await authenticatedUserId(request)) !== null,
		getAdminSudoMethods: async (request) => {
			const auth = runtime.getService('auth')
			if (!auth) return null
			const userId = await authenticatedUserId(request)
			if (!userId) return null
			return {
				methods: await auth.sudoMethods(userId),
				oidcLabel:
					pickLocalizedString(
						auth.providerLabelI18n(),
						localeFromHeaders(request.headers),
						auth.providerLabel() ?? undefined,
					) ?? null,
			}
		},
		beginOidcSudo: async (request, returnTo) => {
			const auth = runtime.getService('auth')
			if (!auth) {
				return { ok: false, status: 503, message: 'Auth service unavailable' }
			}
			bindReauthHandler()
			const started = await auth.beginReauth(request, returnTo)
			if (started.isErr()) {
				const status =
					started.error.code === 'unavailable'
						? 503
						: started.error.code === 'unauthenticated'
							? 401
							: 400
				return { ok: false, status, message: started.error.message }
			}
			return { ok: true, url: started.value }
		},
		// Password re-authentication for sudo grants (verified through core/auth -> accounts).
		// Rate-limited per user inside the accounts verifier; OIDC prompt=login re-auth is handled
		// via `beginOidcSudo` + `bindReauthHandler`.
		verifySudo: async (request, body) => {
			const auth = runtime.getService('auth')
			if (!auth) {
				return { ok: false, status: 503, message: 'Auth service unavailable' }
			}
			const userId = await authenticatedUserId(request)
			if (!userId) {
				return { ok: false, status: 401, message: 'Sign in required' }
			}
			const password =
				typeof body === 'object' && body !== null && 'password' in body
					? Reflect.get(body, 'password')
					: undefined
			if (typeof password !== 'string' || password.length === 0) {
				return { ok: false, status: 400, message: 'Password is required' }
			}
			try {
				const matched = await auth.verifyPassword(userId, password)
				if (matched === null) {
					return { ok: false, status: 501, message: 'Local password verification unavailable' }
				}
				return matched
					? { ok: true, method: 'password' }
					: { ok: false, status: 403, message: 'Invalid password' }
			} catch (error) {
				const message = error instanceof Error ? error.message : 'Sudo verification failed'
				const status = /rate|too many|limit|频繁/i.test(message) ? 429 : 403
				return { ok: false, status, message }
			}
		},
		// Plugin state carries error text; only browser sessions that may open /admin see it.
		authorizeAdminActor: async (request) => {
			const auth = runtime.getService('auth')
			const forum = runtime.getService('forum')
			if (!auth || !forum) return null
			const authentication = await auth.authenticate(request)
			if (authentication.status !== 'authenticated') return null
			// Personal access tokens always carry `scopes`; /admin is session-only.
			if (authentication.scopes !== undefined) return null
			const allowed = forum.can(await forum.principalOf(authentication.userId), 'admin.access')
			return allowed ? authentication.userId : null
		},
		opsHandlers: {
			...(redis
				? {
						'redis-ping': async () => {
							const connections = await Promise.all(
								redis.connectionIds().map(async (id) => ({
									id,
									latencyMs: await redis.ping(id),
								})),
							)
							return { ok: true, connections }
						},
					}
				: {}),
			'bounty-expire': async () => {
				const bounty = runtime.getService('bounty')
				if (!bounty) {
					throw new Error('Bounty plugin is not running')
				}
				const refunded = await bounty.tick()
				return { ok: true, refunded }
			},
			'digest-send': async () => {
				const digest = runtime.getService('digest')
				if (!digest) {
					throw new Error('Digest plugin is not running')
				}
				const result = await digest.sendDigests()
				return { ok: true, ...result }
			},
			'search-reindex': async () => {
				const search = runtime.getService('search')
				if (!search) throw new Error('Search plugin is not running')
				return { ok: true, indexed: await search.reindex() }
			},
			'og-cache-clear': () => {
				const og = runtime.getService('og')
				if (!og) throw new Error('OG plugin is not running')
				return { ok: true, cleared: og.clearCache() }
			},
			'mail-test': async ({ actorId }) => {
				const mail = runtime.getService('mail')
				if (!mail) throw new Error('Mail plugin is not running')
				if (!actorId) throw new Error('Sign in to receive the test mail')
				return { ok: true, ...(await mail.sendTest(actorId)) }
			},
			'jobs-run-scheduled': async () => {
				const modes = runtime.getService('modes')
				if (!modes) throw new Error('Modes plugin is not running')
				return { ok: true, ...(await modes.runScheduled()) }
			},
			recount: async () => {
				const forum = runtime.getService('forum')
				if (!forum) throw new Error('Forum service is not running')
				return { ok: true, ...(await forum.recountTotals()) }
			},
		},
	})

	type BuiltInSpec = readonly [
		id: string,
		ctor: Parameters<PluxumRuntime['registerBuiltIn']>[0],
		options?: Parameters<PluxumRuntime['registerBuiltIn']>[1],
	]
	const builtIns: readonly BuiltInSpec[] = [
		['host-ingress', createIngressPlugin(ingress)],
		['core', ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR }],
		['markdown', ForumMarkdownPlugin],
		['cache', ForumCachePlugin],
		['auth', ForumAuthPlugin, { initialConfig: readAuthBootstrapConfig(), rawRedisKeys: true }],
		['accounts', ForumAccountsPlugin, { migrations: ACCOUNTS_MIGRATIONS_DIR }],
		['api', ForumApiPlugin],
		['posts', ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR }],
		['moderation', ForumModerationPlugin, { migrations: MODERATION_MIGRATIONS_DIR }],
		['rates', ForumRatesPlugin],
		['messages', ForumMessagesPlugin, { migrations: MESSAGES_MIGRATIONS_DIR }],
		['collections', ForumCollectionsPlugin, { migrations: COLLECTIONS_MIGRATIONS_DIR }],
		['annotations', ForumAnnotationsPlugin, { migrations: ANNOTATIONS_MIGRATIONS_DIR }],
		['quotes', ForumQuotesPlugin, { migrations: QUOTES_MIGRATIONS_DIR }],
		['tags', ForumTagsPlugin, { migrations: TAGS_MIGRATIONS_DIR }],
		['follows', ForumFollowsPlugin, { migrations: FOLLOWS_MIGRATIONS_DIR }],
		['forks', ForumForksPlugin, { migrations: FORKS_MIGRATIONS_DIR }],
		['trust', ForumTrustPlugin, { migrations: TRUST_MIGRATIONS_DIR }],
		['bounty', ForumBountyPlugin, { migrations: BOUNTY_MIGRATIONS_DIR }],
		['digest', ForumDigestPlugin, { migrations: DIGEST_MIGRATIONS_DIR }],
		['agents', ForumAgentsPlugin, { migrations: AGENTS_MIGRATIONS_DIR }],
		['weather', ForumWeatherPlugin],
		['push', ForumPushPlugin, { migrations: PUSH_MIGRATIONS_DIR }],
		['notifications', ForumNotificationsPlugin, { migrations: NOTIFICATIONS_MIGRATIONS_DIR }],
		['mail', ForumMailPlugin, { migrations: MAIL_MIGRATIONS_DIR }],
		['modes', ForumModesPlugin, { migrations: MODES_MIGRATIONS_DIR }],
		['attachments', ForumAttachmentsPlugin, { migrations: ATTACHMENTS_MIGRATIONS_DIR }],
		['footer', ForumFooterPlugin],
		['presence', ForumPresencePlugin],
		['search', ForumSearchPlugin, { migrations: SEARCH_MIGRATIONS_DIR }],
		['og', ForumOgPlugin],
		['activitypub', ForumActivityPubPlugin, { migrations: ACTIVITYPUB_MIGRATIONS_DIR }],
		// Only the official edition runs it; every other forum installs from it in /admin.
		...(marketEdition() === 'official'
			? [['market', ForumMarketPlugin, { migrations: MARKET_MIGRATIONS_DIR }] as const]
			: []),
	]
	for (const [id, ctor, options] of builtIns) {
		if (!runtime.getState(id)) runtime.registerBuiltIn(ctor, options)
	}
	await installer.loadInstalled()

	await runtime.startAll()
	bindReauthHandler()
	const stopSafetyChecks = installer.startSafetyChecks()

	const apiFetch = createInProcessFetch(httpApp)
	setInProcessApiFetch((request) => apiFetch(request))
	setInstalledWebPlugins(() => runtime.listWebFrontends().map(({ module }) => module))
	setInstalledPluginMessages(runtime)
	const importMap = clientDir ? readImportMap(clientDir) : null

	let closing = false
	const shutdown = async () => {
		if (closing) return
		closing = true
		stopSafetyChecks()
		await runtime.close().catch(() => {})
		await redis?.close().catch(() => {})
		await db.close().catch(() => {})
	}
	if (production) {
		process.once('SIGINT', () => {
			void shutdown().finally(() => process.exit(0))
		})
		process.once('SIGTERM', () => {
			void shutdown().finally(() => process.exit(0))
		})
	}

	const rootApp = await createPluxumSingleProcessServer({
		httpApp,
		runtime,
		clientAssetsDir: clientDir ? resolve(clientDir, 'assets') : undefined,
		publicAssetsDir: publicDir,
		extraActionOrigins: () => [
			process.env.FORUM_WEB_PUBLIC_ORIGIN,
			process.env.FORUM_PUBLIC_ORIGIN,
		],
		getServerBuild: () => import('virtual:react-router/server-build'),
		getLoadContext: () => {
			const ctx = new RouterContextProvider()
			ctx.set(pluxumServerContext, {
				apiFetch,
				runtime,
				epoch: runtime.getEpoch(),
				importMap,
				hostRoutes,
			})
			return ctx
		},
		listen: false,
	})

	const wrappedApp = wrapHostSecurityAndLimits(rootApp, production)
	const shouldListen =
		production && process.env.IS_RR_BUILD_REQUEST !== 'yes' && process.env.PLUXUM_NO_LISTEN !== '1'
	if (shouldListen) {
		const server = serve({
			fetch: wrappedApp.fetch,
			port: Number(process.env.PORT ?? 3000),
			hostname: process.env.HOST?.trim() || '127.0.0.1',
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

	return { rootApp: wrappedApp }
}

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024
const UPLOAD_MAX_BODY_BYTES = 32 * 1024 * 1024
const UPLOAD_PATH_RE = /^\/api\/forum\/ext\/forum-attachments(?:\/|$)/
const SECURITY_SKIP_RE =
	/^\/(?:plugin-assets\/|api\/forum\/ext\/(?:forum-attachments|forum-og)\/|ap\/|\.well-known\/)/

function maxBodyBytesFor(pathname: string): number {
	return UPLOAD_PATH_RE.test(pathname) ? UPLOAD_MAX_BODY_BYTES : DEFAULT_MAX_BODY_BYTES
}

function isHttpsRequest(request: Request): boolean {
	const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
	if (proto) return proto === 'https'
	return new URL(request.url).protocol === 'https:'
}

/** The request's body, or null when it is larger than `limit` (told early when it says so itself). */
async function readBodyWithinLimit(request: Request, limit: number): Promise<ArrayBuffer | null> {
	if (Number(request.headers.get('content-length') ?? 0) > limit) return null
	if (request.body === null) return new ArrayBuffer(0)
	const reader = request.body.getReader()
	const chunks: Uint8Array[] = []
	let total = 0
	while (total <= limit) {
		// oxlint-disable-next-line no-await-in-loop -- stream chunks arrive sequentially.
		const { done, value } = await reader.read()
		if (done) {
			const merged = new Uint8Array(total)
			let offset = 0
			for (const chunk of chunks) {
				merged.set(chunk, offset)
				offset += chunk.byteLength
			}
			return merged.buffer
		}
		total += value.byteLength
		chunks.push(value)
	}
	await reader.cancel().catch(() => undefined)
	return null
}

function isPrefetchRequest(request: Request): boolean {
	const secPurpose = request.headers.get('sec-purpose')?.toLowerCase() ?? ''
	if (secPurpose.includes('prefetch')) return true
	const purpose = request.headers.get('purpose')?.toLowerCase() ?? ''
	return purpose.includes('prefetch')
}

function applyPrefetchCacheControl(response: Response, request: Request): Response {
	if (request.method.toUpperCase() !== 'GET' || !response.ok) return response
	const pathname = new URL(request.url).pathname
	if (!pathname.endsWith('.data') || !isPrefetchRequest(request)) return response
	if (response.headers.has('Cache-Control')) return response
	const headers = new Headers(response.headers)
	// Let the browser reuse a hovered `.data` prefetch on the ensuing click without caching on CDNs.
	headers.set('Cache-Control', 'private, max-age=8')
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

function applySecurityHeaders(response: Response, request: Request, production: boolean): Response {
	const contentType = response.headers.get('content-type') ?? ''
	if (!contentType.includes('text/html')) return applyPrefetchCacheControl(response, request)
	const pathname = new URL(request.url).pathname
	if (SECURITY_SKIP_RE.test(pathname)) return response
	const headers = new Headers(response.headers)
	headers.set('X-Content-Type-Options', 'nosniff')
	headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
	headers.set('X-Frame-Options', 'DENY')
	if (!headers.has('Content-Security-Policy')) {
		headers.set(
			'Content-Security-Policy',
			"frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
		)
	}
	if (!headers.has('Content-Security-Policy-Report-Only')) {
		// Report-only until inline hydration scripts and third-party plugin assets are validated with nonces.
		headers.set(
			'Content-Security-Policy-Report-Only',
			"default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self' data:; connect-src 'self' https://cloudflareinsights.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
		)
	}
	if (production && isHttpsRequest(request)) {
		headers.set('Strict-Transport-Security', 'max-age=31536000')
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

function tooLarge(): Response {
	const { key, message } = errorDetail('request.too_large')
	return Response.json({ error: { code: 'invalid', key, message } }, { status: 413 })
}

function wrapHostSecurityAndLimits(inner: Hono, production: boolean): Hono {
	const wrapped: Hono = Object.create(inner)
	wrapped.fetch = async (request, env, executionCtx) => {
		const req = request instanceof Request ? request : new Request(request)
		const method = req.method.toUpperCase()
		let forwardReq = req
		if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
			const limit = maxBodyBytesFor(new URL(req.url).pathname)
			if (req.body !== null) {
				const buffered = await readBodyWithinLimit(req, limit)
				if (buffered === null) return tooLarge()
				const headers = new Headers(req.headers)
				headers.set('content-length', String(buffered.byteLength))
				forwardReq = new Request(req.url, {
					method: req.method,
					headers,
					body: buffered,
					redirect: req.redirect,
					signal: req.signal,
				})
			}
		}
		const response = await inner.fetch(forwardReq, env, executionCtx)
		return applySecurityHeaders(response, forwardReq, production)
	}
	return wrapped
}

const booted = await getOrCreateDevSingleton('pluxum-web:bootedServer', () => bootWebHost())

export default booted.rootApp

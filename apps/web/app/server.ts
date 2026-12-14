import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGENTS_MIGRATIONS_DIR, ForumAgentsPlugin } from '@pluxum/agents'
import { ForumApiPlugin } from '@pluxum/api'
import { ACCOUNTS_MIGRATIONS_DIR, ForumAccountsPlugin, ForumAuthPlugin } from '@pluxum/auth'
import { BOUNTY_MIGRATIONS_DIR, ForumBountyPlugin } from '@pluxum/bounty'
import {
	CORE_MIGRATIONS_DIR,
	ForumCachePlugin,
	ForumCorePlugin,
	ForumMarkdownPlugin,
} from '@pluxum/core'
import { DIGEST_MIGRATIONS_DIR, ForumDigestPlugin } from '@pluxum/digest'
import { FOLLOWS_MIGRATIONS_DIR, ForumFollowsPlugin } from '@pluxum/follows'
import { FORKS_MIGRATIONS_DIR, ForumForksPlugin } from '@pluxum/forks'
import { ForumFooterPlugin } from '@pluxum/footer'
import { ForumPresencePlugin } from '@pluxum/presence'
import { ForumSearchPlugin, SEARCH_MIGRATIONS_DIR } from '@pluxum/search'
import { ForumOgPlugin, OG_WORKER_FILE } from '@pluxum/og'
import { ACTIVITYPUB_MIGRATIONS_DIR, ForumActivityPubPlugin } from '@pluxum/activitypub'
import { ATTACHMENTS_MIGRATIONS_DIR, ForumAttachmentsPlugin } from '@pluxum/attachments'
import { ForumPostsPlugin, POSTS_MIGRATIONS_DIR } from '@pluxum/posts'
import { ANNOTATIONS_MIGRATIONS_DIR, ForumAnnotationsPlugin } from '@pluxum/annotations'
import { COLLECTIONS_MIGRATIONS_DIR, ForumCollectionsPlugin } from '@pluxum/collections'
import { ForumMessagesPlugin, MESSAGES_MIGRATIONS_DIR } from '@pluxum/messages'
import {
	ForumModerationPlugin,
	ForumRatesPlugin,
	MODERATION_MIGRATIONS_DIR,
} from '@pluxum/moderation'
import { ForumQuotesPlugin, QUOTES_MIGRATIONS_DIR } from '@pluxum/quotes'
import { ForumTagsPlugin, TAGS_MIGRATIONS_DIR } from '@pluxum/tags'
import { ForumTrustPlugin, TRUST_MIGRATIONS_DIR } from '@pluxum/trust'
import { ForumMailPlugin, MAIL_MIGRATIONS_DIR } from '@pluxum/mail'
import { ForumModesPlugin, MODES_MIGRATIONS_DIR } from '@pluxum/modes'
import { ForumNotificationsPlugin, NOTIFICATIONS_MIGRATIONS_DIR } from '@pluxum/notifications'
import { ForumPushPlugin, PUSH_MIGRATIONS_DIR } from '@pluxum/push'
import { ForumWeatherPlugin } from '@pluxum/weather'
import {
	createPgRuntimeDatabase,
	createPgliteRuntimeDatabase,
	loadOrCreateKeyringFile,
	parseRedisConnectionsEnv,
	PluxumRuntime,
	registerSharedModuleHooks,
	resolveSharedModulesWith,
	RuntimeRedisManager,
	RuntimeStorageManager,
	RuntimeWorkersManager,
	type RuntimeDatabase,
	type RuntimeStorageDriverConfig,
} from '@pluxum/runtime'
import {
	createInProcessFetch,
	createIngressPlugin,
	createPluxumHttpApp,
	createPluxumSingleProcessServer,
} from '@pluxum/runtime/http'
import { getOrCreateDevSingleton } from '@pluxum/runtime/vite'
import { BACKEND_SHARED_MODULES } from '@pluxum/sdk'
import type { Hono } from 'hono'
import { RouterContextProvider } from 'react-router'
import { setInProcessApiFetch } from './lib/forum-api.server'
import { pluxumServerContext } from './server-context'

function installHostSharedHooks(): void {
	getOrCreateDevSingleton('pluxum-web:sharedHooks', () => {
		const specifiers = [
			...new Set([
				...BACKEND_SHARED_MODULES,
				'react',
				'react/jsx-runtime',
				'react/jsx-dev-runtime',
				'react-dom',
				'react-dom/client',
				'react-dom/server',
				'react-router',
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

function resolveStorageManager(dataDir: string): RuntimeStorageManager {
	const endpoint = process.env.PLUXUM_STORAGE_S3_ENDPOINT?.trim()
	const accessKeyId = process.env.PLUXUM_STORAGE_S3_ACCESS_KEY_ID?.trim()
	const secretAccessKey = process.env.PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY?.trim()
	if (endpoint && accessKeyId && secretAccessKey) {
		const cfg: RuntimeStorageDriverConfig = {
			type: 's3',
			endpoint,
			accessKeyId,
			secretAccessKey,
			region: process.env.PLUXUM_STORAGE_S3_REGION?.trim() || undefined,
		}
		return new RuntimeStorageManager(cfg)
	}
	return new RuntimeStorageManager({
		type: 'local',
		rootDir: process.env.PLUXUM_STORAGE_DIR?.trim() || resolve(dataDir, 'storage'),
	})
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

interface HostBootState {
	readonly rootApp: Hono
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
				ctx.set(pluxumServerContext, { apiFetch, runtime, epoch: 0 })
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
	)
	const storage = resolveStorageManager(dataDir)
	const workers = getOrCreateDevSingleton(
		'pluxum-web:workers',
		() => new RuntimeWorkersManager({ entries: { og: OG_WORKER_FILE } }),
	)

	const runtime = getOrCreateDevSingleton(
		'pluxum-web:runtime',
		() => new PluxumRuntime({ db, keyring, redis, storage, workers }),
	)

	const { app: httpApp, ingress } = createPluxumHttpApp({
		runtime,
		// Plugin state carries error text; only accounts that may open /admin see it.
		authorizeAdmin: async (request) => {
			const auth = runtime.getService('auth')
			const forum = runtime.getService('forum')
			if (!auth || !forum) return false
			const authentication = await auth.authenticate(request)
			if (authentication.status !== 'authenticated') return false
			return forum.can(await forum.principalOf(authentication.userId), 'admin.access')
		},
	})

	if (!runtime.getState('host-ingress')) {
		runtime.registerBuiltIn(createIngressPlugin(ingress))
	}
	if (!runtime.getState('core')) {
		runtime.registerBuiltIn(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	}
	if (!runtime.getState('markdown')) {
		runtime.registerBuiltIn(ForumMarkdownPlugin)
	}
	if (!runtime.getState('cache')) {
		runtime.registerBuiltIn(ForumCachePlugin)
	}
	if (!runtime.getState('auth')) {
		const authBootstrap = readAuthBootstrapConfig()
		runtime.registerBuiltIn(ForumAuthPlugin, {
			initialConfig: authBootstrap,
			rawRedisKeys: true,
		})
	}
	if (!runtime.getState('accounts')) {
		runtime.registerBuiltIn(ForumAccountsPlugin, { migrations: ACCOUNTS_MIGRATIONS_DIR })
	}
	if (!runtime.getState('api')) {
		runtime.registerBuiltIn(ForumApiPlugin)
	}
	if (!runtime.getState('posts')) {
		runtime.registerBuiltIn(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
	}
	if (!runtime.getState('moderation')) {
		runtime.registerBuiltIn(ForumModerationPlugin, { migrations: MODERATION_MIGRATIONS_DIR })
	}
	if (!runtime.getState('rates')) {
		runtime.registerBuiltIn(ForumRatesPlugin)
	}
	if (!runtime.getState('messages')) {
		runtime.registerBuiltIn(ForumMessagesPlugin, { migrations: MESSAGES_MIGRATIONS_DIR })
	}
	if (!runtime.getState('collections')) {
		runtime.registerBuiltIn(ForumCollectionsPlugin, { migrations: COLLECTIONS_MIGRATIONS_DIR })
	}
	if (!runtime.getState('annotations')) {
		runtime.registerBuiltIn(ForumAnnotationsPlugin, { migrations: ANNOTATIONS_MIGRATIONS_DIR })
	}
	if (!runtime.getState('quotes')) {
		runtime.registerBuiltIn(ForumQuotesPlugin, { migrations: QUOTES_MIGRATIONS_DIR })
	}
	if (!runtime.getState('tags')) {
		runtime.registerBuiltIn(ForumTagsPlugin, { migrations: TAGS_MIGRATIONS_DIR })
	}
	if (!runtime.getState('follows')) {
		runtime.registerBuiltIn(ForumFollowsPlugin, { migrations: FOLLOWS_MIGRATIONS_DIR })
	}
	if (!runtime.getState('forks')) {
		runtime.registerBuiltIn(ForumForksPlugin, { migrations: FORKS_MIGRATIONS_DIR })
	}
	if (!runtime.getState('trust')) {
		runtime.registerBuiltIn(ForumTrustPlugin, { migrations: TRUST_MIGRATIONS_DIR })
	}
	if (!runtime.getState('bounty')) {
		runtime.registerBuiltIn(ForumBountyPlugin, { migrations: BOUNTY_MIGRATIONS_DIR })
	}
	if (!runtime.getState('digest')) {
		runtime.registerBuiltIn(ForumDigestPlugin, { migrations: DIGEST_MIGRATIONS_DIR })
	}
	if (!runtime.getState('agents')) {
		runtime.registerBuiltIn(ForumAgentsPlugin, { migrations: AGENTS_MIGRATIONS_DIR })
	}
	if (!runtime.getState('weather')) {
		runtime.registerBuiltIn(ForumWeatherPlugin)
	}
	if (!runtime.getState('push')) {
		runtime.registerBuiltIn(ForumPushPlugin, { migrations: PUSH_MIGRATIONS_DIR })
	}
	if (!runtime.getState('notifications')) {
		runtime.registerBuiltIn(ForumNotificationsPlugin, {
			migrations: NOTIFICATIONS_MIGRATIONS_DIR,
		})
	}
	if (!runtime.getState('mail')) {
		runtime.registerBuiltIn(ForumMailPlugin, { migrations: MAIL_MIGRATIONS_DIR })
	}
	if (!runtime.getState('modes')) {
		runtime.registerBuiltIn(ForumModesPlugin, { migrations: MODES_MIGRATIONS_DIR })
	}
	if (!runtime.getState('attachments')) {
		runtime.registerBuiltIn(ForumAttachmentsPlugin, { migrations: ATTACHMENTS_MIGRATIONS_DIR })
	}
	if (!runtime.getState('footer')) {
		runtime.registerBuiltIn(ForumFooterPlugin)
	}
	if (!runtime.getState('presence')) {
		runtime.registerBuiltIn(ForumPresencePlugin)
	}
	if (!runtime.getState('search')) {
		runtime.registerBuiltIn(ForumSearchPlugin, { migrations: SEARCH_MIGRATIONS_DIR })
	}
	if (!runtime.getState('og')) {
		runtime.registerBuiltIn(ForumOgPlugin)
	}
	if (!runtime.getState('activitypub')) {
		runtime.registerBuiltIn(ForumActivityPubPlugin, { migrations: ACTIVITYPUB_MIGRATIONS_DIR })
	}

	await runtime.startAll()

	const apiFetch = createInProcessFetch(httpApp)
	setInProcessApiFetch((request) => apiFetch(request))

	let closing = false
	const shutdown = async () => {
		if (closing) return
		closing = true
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
			})
			return ctx
		},
		port: Number(process.env.PORT ?? 3000),
		hostname: process.env.HOST?.trim() || '127.0.0.1',
	})

	return { rootApp }
}

const booted = await getOrCreateDevSingleton('pluxum-web:bootedServer', () => bootWebHost())

export default booted.rootApp

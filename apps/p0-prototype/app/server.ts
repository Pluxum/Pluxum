import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
	PluxumRuntime,
	readPluginManifest,
	registerSharedModuleHooks,
	resolveSharedModulesWith,
} from '@pluxum/runtime'
import {
	createInProcessFetch,
	createPluxumHttpApp,
	createPluxumSingleProcessServer,
} from '@pluxum/runtime/http'
import { getOrCreateDevSingleton } from '@pluxum/runtime/vite'
import { getDevImportMap, type ImportMapData } from '@pluxum/runtime/web'
import { BACKEND_SHARED_MODULES, definePlugin } from '@pluxum/sdk'
import type { RegisteredWebPluginEntry, WebPluginSpec } from '@pluxum/sdk/web'
import type { Hono } from 'hono'
import React from 'react'
import { RouterContextProvider } from 'react-router'
import HelloBuiltinPlugin from '../plugins/hello-builtin/server'
import { createActionRegistry, type ActionRegistry } from './action-registry'
import { helloBuiltinWebPlugin } from '../plugins/hello-builtin/web'
import { setRegisteredWebPlugins, type ExternalWebAssetDescriptor } from './lib/web-plugins'
import { pluxumServerContext } from './server-context'

const SHARED_CLIENT_MODULES: readonly string[] = [
	'react',
	'react/jsx-runtime',
	'react-dom',
	'react-router',
	'@heroui/react',
	'@pluxum/sdk/web',
	'@pluxum/ui',
]

function installHostSharedHooks(): void {
	getOrCreateDevSingleton('p0-prototype:sharedHooks', () => {
		const specifiers = [
			...new Set([
				...BACKEND_SHARED_MODULES,
				...SHARED_CLIENT_MODULES,
				'react/jsx-dev-runtime',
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

interface PackageWebManifest {
	readonly client?: string
	readonly server?: string
	readonly css?: string
}

function readPackageWebManifest(rawJson: unknown): {
	readonly version: string
	readonly web?: PackageWebManifest
} {
	if (typeof rawJson !== 'object' || rawJson === null) {
		return { version: '0.0.0' }
	}
	const rawVersion = Reflect.get(rawJson, 'version')
	const version = typeof rawVersion === 'string' && rawVersion.length > 0 ? rawVersion : '0.0.0'
	const pluxum = Reflect.get(rawJson, 'pluxum')
	if (typeof pluxum !== 'object' || pluxum === null) {
		return { version }
	}
	const web = Reflect.get(pluxum, 'web')
	if (typeof web !== 'object' || web === null) {
		return { version }
	}
	const client = Reflect.get(web, 'client')
	const server = Reflect.get(web, 'server')
	const css = Reflect.get(web, 'css')
	return {
		version,
		web: {
			client: typeof client === 'string' ? client : undefined,
			server: typeof server === 'string' ? server : undefined,
			css: typeof css === 'string' ? css : undefined,
		},
	}
}

function isWebPluginSpec(value: unknown): value is WebPluginSpec {
	return typeof value === 'object' && value !== null
}

function resolveClientBuildDir(): string | undefined {
	const currentDir = dirname(fileURLToPath(import.meta.url))
	const candidates = [
		resolve(currentDir, '../client'),
		resolve(currentDir, '../../client'),
		resolve(process.cwd(), 'build/client'),
	]
	return candidates.find((candidate) => existsSync(resolve(candidate, 'pluxum-importmap.json')))
}

function resolvePublicDir(): string | undefined {
	const candidates = [
		resolve(dirname(fileURLToPath(import.meta.url)), '../../public'),
		resolve(process.cwd(), 'public'),
	]
	return candidates.find((candidate) => existsSync(candidate))
}

async function readProdImportMap(clientDir: string | undefined): Promise<ImportMapData> {
	if (!clientDir) {
		return getDevImportMap(SHARED_CLIENT_MODULES)
	}
	const manifestPath = resolve(clientDir, 'pluxum-importmap.json')
	if (!existsSync(manifestPath)) {
		return getDevImportMap(SHARED_CLIENT_MODULES)
	}
	const parsed: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
	if (
		typeof parsed === 'object' &&
		parsed !== null &&
		'imports' in parsed &&
		typeof parsed.imports === 'object' &&
		parsed.imports !== null
	) {
		const imports: Record<string, string> = {}
		for (const [key, val] of Object.entries(parsed.imports)) {
			if (typeof val === 'string') {
				imports[key] = val
			}
		}
		return { imports }
	}
	return getDevImportMap(SHARED_CLIENT_MODULES)
}

async function runSequential<T>(
	items: readonly T[],
	fn: (item: T) => Promise<void>,
): Promise<void> {
	await items.reduce<Promise<void>>((chain, item) => chain.then(() => fn(item)), Promise.resolve())
}

async function discoverExternalPluginDirs(rootDir: string): Promise<string[]> {
	if (existsSync(resolve(rootDir, 'package.json'))) {
		return [rootDir]
	}
	const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => [])
	const dirs: string[] = []
	for (const entry of entries) {
		if (!entry.isDirectory()) continue
		const candidate = resolve(rootDir, entry.name)
		if (existsSync(resolve(candidate, 'package.json'))) {
			dirs.push(candidate)
		}
	}
	return dirs.toSorted()
}

interface HostBootState {
	readonly rootApp: Hono
}

async function bootP0Host(): Promise<HostBootState> {
	const runtime = getOrCreateDevSingleton('p0-prototype:runtime', () => new PluxumRuntime())
	const dbPool = getOrCreateDevSingleton('p0-prototype:db-pool', () => ({ id: randomUUID() }))
	const pluginAssetDirs = new Map<string, string>()

	let abortCount = 0
	let actionCount = 0
	const externalSsrReactRefs: unknown[] = []
	const externalWebAssets: ExternalWebAssetDescriptor[] = []
	const webPlugins: RegisteredWebPluginEntry[] = [
		{ id: 'hello-builtin', spec: helloBuiltinWebPlugin },
	]

	const registry = createActionRegistry()
	const { app: httpApp } = createPluxumHttpApp({
		runtime,
		pluginAssetDirs,
		// A prototype on loopback: the acceptance test reads the plugin state anonymously.
		authorizeAdmin: () => true,
		configureRoutes(app) {
			app.get('/api/forum/auth/demo-cookies', (c) => {
				c.header('set-cookie', 'pluxum_sid=demo-sid; Path=/; HttpOnly', { append: true })
				c.header('set-cookie', 'pluxum_csrf=demo-csrf; Path=/', { append: true })
				return c.json({ ok: true, cookiesIssued: 2 })
			})

			app.get('/api/forum/stream/long-poll', async (c) => {
				await new Promise<void>((resolveWait) => {
					const signal = c.req.raw.signal
					if (signal.aborted) {
						abortCount += 1
						resolveWait()
						return
					}
					const timer = setTimeout(() => {
						signal.removeEventListener('abort', onAbort)
						resolveWait()
					}, 10_000)
					const onAbort = () => {
						clearTimeout(timer)
						abortCount += 1
						resolveWait()
					}
					signal.addEventListener('abort', onAbort, { once: true })
				})
				if (c.req.raw.signal.aborted) {
					return c.text('Aborted', 408)
				}
				return c.json({ ok: true })
			})

			app.get('/api/forum/debug/aborts', (c) => c.json({ abortCount }))

			app.get('/api/forum/debug/ssr-react', (c) =>
				c.json({
					hasExternal: externalSsrReactRefs.length > 0,
					sameReact:
						externalSsrReactRefs.length > 0 && externalSsrReactRefs.every((ref) => ref === React),
				}),
			)

			app.get('/api/forum/debug/action-count', (c) => c.json({ actionCount }))

			app.get('/api/forum/debug/pool-id', (c) =>
				c.json({
					poolId: dbPool.id,
					epoch: runtime.getEpoch(),
				}),
			)

			app.get('/.well-known/webfinger', (c) =>
				c.json({ subject: 'acct:demo@pluxum.example', aliases: [] }),
			)
			app.get('/nodeinfo/2.0', (c) =>
				c.json({ version: '2.0', software: { name: 'pluxum-p0', version: '0.1.0' } }),
			)
			app.get('/ap/actors/demo', (c) => c.json({ type: 'Person', preferredUsername: 'demo' }))
			registry.mount(app)
		},
	})

	class HostHttpRegistryPlugin extends definePlugin({
		id: 'host-http-registry',
		provides: 'httpRegistry',
	}) {
		setup(): ActionRegistry {
			return registry
		}
	}

	if (!runtime.getState('host-http-registry')) {
		runtime.registerBuiltIn(HostHttpRegistryPlugin)
	}
	if (!runtime.getState('hello-builtin')) {
		runtime.registerBuiltIn(HelloBuiltinPlugin)
	}

	const extRootDir = process.env.PLUXUM_EXTERNAL_PLUGINS_DIR
	if (extRootDir) {
		const pluginDirs = await discoverExternalPluginDirs(resolve(extRootDir))
		await runSequential(pluginDirs, async (pluginDir) => {
			const review = await readPluginManifest(pluginDir)
			if (!runtime.getState(review.manifest.pluxum.id)) {
				await runtime.loadExternal(pluginDir)
			}
			const rawPkg: unknown = JSON.parse(await readFile(resolve(pluginDir, 'package.json'), 'utf8'))
			const parsedPkg = readPackageWebManifest(rawPkg)
			const web = parsedPkg.web
			if (web?.client && web.server) {
				const clientFile = resolve(pluginDir, web.client)
				const assetDir = dirname(clientFile)
				const mountId = `${review.manifest.pluxum.id}@${parsedPkg.version}`
				pluginAssetDirs.set(mountId, assetDir)

				const clientRel = relative(assetDir, clientFile).replaceAll('\\', '/')
				const cssRel = web.css
					? relative(assetDir, resolve(pluginDir, web.css)).replaceAll('\\', '/')
					: undefined

				externalWebAssets.push({
					id: review.manifest.pluxum.id,
					version: parsedPkg.version,
					clientUrl: `/plugin-assets/${mountId}/${clientRel}`,
					cssUrl: cssRel ? `/plugin-assets/${mountId}/${cssRel}` : undefined,
				})

				const ssrWebMod: unknown = await import(pathToFileURL(resolve(pluginDir, web.server)).href)
				if (typeof ssrWebMod === 'object' && ssrWebMod !== null) {
					if ('reactRef' in ssrWebMod) {
						externalSsrReactRefs.push(Reflect.get(ssrWebMod, 'reactRef'))
					}
					const exportedSpec = Reflect.get(ssrWebMod, 'default')
					if (isWebPluginSpec(exportedSpec)) {
						webPlugins.push({ id: review.manifest.pluxum.id, spec: exportedSpec })
					}
				}
			}
		})
	}

	await runtime.startAll()
	setRegisteredWebPlugins(webPlugins)

	const production = process.env.NODE_ENV === 'production'
	const clientDir = production ? resolveClientBuildDir() : undefined
	const publicDir = resolvePublicDir()
	const importMap = production
		? await readProdImportMap(clientDir)
		: getDevImportMap(SHARED_CLIENT_MODULES)

	const apiFetch = createInProcessFetch(httpApp)

	const rootApp = await createPluxumSingleProcessServer({
		httpApp,
		runtime,
		clientAssetsDir: clientDir ? resolve(clientDir, 'assets') : undefined,
		publicAssetsDir: publicDir,
		extraActionOrigins: () => [process.env.FORUM_WEB_PUBLIC_ORIGIN],
		getServerBuild: () => import('virtual:react-router/server-build'),
		getLoadContext: () => {
			const ctx = new RouterContextProvider()
			ctx.set(pluxumServerContext, {
				apiFetch,
				runtime,
				epoch: runtime.getEpoch(),
				importMap,
				externalWebAssets: [...externalWebAssets],
				incrementActionCount: () => {
					actionCount += 1
					return actionCount
				},
				getActionCount: () => actionCount,
			})
			return ctx
		},
	})

	return { rootApp }
}

const booted = await getOrCreateDevSingleton('p0-prototype:bootedServer', () => bootP0Host())

export default booted.rootApp

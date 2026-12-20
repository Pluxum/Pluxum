import { FRONTEND_SHARED_MODULES } from '@pluxum/sdk/web'
import { createRequire } from 'node:module'
import { resolve as pathResolve } from 'node:path'
import type { Plugin as VitePlugin } from 'vite'
import { PLUGIN_EPOCH_HEADER } from '../http/constants.ts'

const VIRTUAL_SHARED_PREFIX = '\0pluxum-shared:'

const MODULES_WITH_DEFAULT_EXPORT = new Set<string>([
	'@tanstack/react-query',
	'lucide-react',
	'@tiptap/core',
])

/**
 * CommonJS packages among the shared modules. Rolldown cannot see their named exports
 * statically, so the shim re-exports them by name. The names are read from the installed
 * package at build time, so a React upgrade that adds an export needs no change here.
 */
const CJS_SHARED_MODULES = new Set<string>([
	'react',
	'react/jsx-runtime',
	'react/jsx-dev-runtime',
	'react-dom',
])

const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/

function readCjsExportNames(specifier: string, root: string): readonly string[] {
	const requireFromRoot = createRequire(pathResolve(root, 'package.json'))
	const loaded: unknown = requireFromRoot(specifier)
	if (typeof loaded !== 'object' || loaded === null) {
		throw new TypeError(`Shared module "${specifier}" did not load as a CommonJS exports object`)
	}
	return Object.keys(loaded)
		.filter((name) => name !== 'default' && name !== '__esModule' && IDENTIFIER_RE.test(name))
		.toSorted()
}

function buildVirtualModuleSource(specifier: string, root: string): string {
	if (CJS_SHARED_MODULES.has(specifier)) {
		const cjsExports = readCjsExportNames(specifier, root)
		const specLiteral = JSON.stringify(specifier)
		return [
			`import * as ns from ${specLiteral};`,
			`const mod = ns.default ?? ns;`,
			`export default mod;`,
			`export const { ${cjsExports.join(', ')} } = mod;`,
			'',
		].join('\n')
	}
	const lines = [`export * from ${JSON.stringify(specifier)};`]
	if (MODULES_WITH_DEFAULT_EXPORT.has(specifier)) {
		lines.push(`export { default } from ${JSON.stringify(specifier)};`)
	}
	return `${lines.join('\n')}\n`
}

export interface ImportMapData {
	readonly imports: Readonly<Record<string, string>>
}

export interface PluxumSharedModulesViteOptions {
	readonly modules?: readonly string[]
	readonly manifestFileName?: string
	readonly publicBase?: string
	readonly devPrefix?: string
}

export function slugForSharedModule(specifier: string): string {
	return specifier
		.replace(/^@/, '')
		.replaceAll('/', '__')
		.replaceAll(/[^a-zA-Z0-9_-]/g, '_')
}

const withTrailingSlash = (value: string): string => (value.endsWith('/') ? value : `${value}/`)

function isNonClientEnv(ctx: object): boolean {
	const env: unknown = Reflect.get(ctx, 'environment')
	return typeof env === 'object' && env !== null && Reflect.get(env, 'name') !== 'client'
}

export function getDevImportMap(
	modules: readonly string[] = FRONTEND_SHARED_MODULES,
	devPrefix = '/__pluxum_shared/',
): ImportMapData {
	const base = withTrailingSlash(devPrefix)
	const imports: Record<string, string> = {}
	for (const specifier of modules) {
		imports[specifier] = `${base}${slugForSharedModule(specifier)}.js`
	}
	return { imports }
}

/**
 * Safely serializes an Import Map JSON string for inline `<script type="importmap">` emission.
 */
export function serializeImportMap(importMap: ImportMapData): string {
	return JSON.stringify(importMap).replaceAll('<', '\\u003c')
}

/**
 * Vite 8 plugin that emits fixed-signature shared frontend chunks + `pluxum-importmap.json`
 * during client production builds, and serves matching shared entry shims during Vite dev mode.
 */
export function pluxumSharedModulesVite(
	options: PluxumSharedModulesViteOptions = {},
): VitePlugin[] {
	const modules = options.modules ?? FRONTEND_SHARED_MODULES
	const manifestFileName = options.manifestFileName ?? 'pluxum-importmap.json'
	const publicBase = withTrailingSlash(options.publicBase ?? '/')
	const devPrefix = withTrailingSlash(options.devPrefix ?? '/__pluxum_shared/')

	let root = process.cwd()
	const slugToSpecifier = new Map<string, string>()
	for (const specifier of modules) {
		slugToSpecifier.set(`${slugForSharedModule(specifier)}.js`, specifier)
	}

	const sharedHooks: Pick<VitePlugin, 'configResolved' | 'resolveId' | 'load'> = {
		configResolved(config) {
			root = config.root
		},
		resolveId(id) {
			return id.startsWith(VIRTUAL_SHARED_PREFIX) ? id : null
		},
		load(id) {
			if (!id.startsWith(VIRTUAL_SHARED_PREFIX)) return null
			return buildVirtualModuleSource(id.slice(VIRTUAL_SHARED_PREFIX.length), root)
		},
	}

	const sharedBuildPlugin: VitePlugin = {
		name: 'pluxum:shared-modules-build',
		apply: 'build',
		...sharedHooks,
		buildStart() {
			if (isNonClientEnv(this)) return
			for (const specifier of modules) {
				this.emitFile({
					type: 'chunk',
					id: `${VIRTUAL_SHARED_PREFIX}${specifier}`,
					preserveSignature: 'strict',
					name: `shared/${slugForSharedModule(specifier)}`,
				})
			}
		},
		generateBundle(_outputOptions, bundle) {
			if (isNonClientEnv(this)) return
			const imports: Record<string, string> = {}
			for (const outputItem of Object.values(bundle)) {
				if (outputItem.type !== 'chunk') continue
				const facadeId = outputItem.facadeModuleId
				if (!facadeId || !facadeId.startsWith(VIRTUAL_SHARED_PREFIX)) continue
				const specifier = facadeId.slice(VIRTUAL_SHARED_PREFIX.length)
				imports[specifier] = `${publicBase}${outputItem.fileName}`
			}
			this.emitFile({
				type: 'asset',
				fileName: manifestFileName,
				source: `${JSON.stringify({ imports }, null, 2)}\n`,
			})
		},
	}

	const sharedDevPlugin: VitePlugin = {
		name: 'pluxum:shared-modules-dev',
		apply: 'serve',
		...sharedHooks,
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				const rawUrl = req.url ?? ''
				const qIdx = rawUrl.indexOf('?')
				const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
				if (!pathname.startsWith(devPrefix)) {
					next()
					return
				}
				const fileName = pathname.slice(devPrefix.length)
				const specifier = slugToSpecifier.get(fileName)
				if (!specifier) {
					next()
					return
				}
				void (async () => {
					try {
						const transformed = await server.transformRequest(
							`${VIRTUAL_SHARED_PREFIX}${specifier}`,
						)
						if (!transformed) {
							res.statusCode = 404
							res.end('Not found')
							return
						}
						res.statusCode = 200
						res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
						res.setHeader('Cache-Control', 'no-cache')
						res.end(transformed.code)
					} catch (error) {
						next(error)
					}
				})()
			})
		},
	}

	return [sharedBuildPlugin, sharedDevPlugin]
}

/**
 * Tracks `X-Pluxum-Plugin-Epoch` returned by API calls on the client so SPA navigation
 * falls back to a full document reload once plugins are installed/reloaded on the server.
 */
export class PluginEpochTracker {
	private currentEpoch: number | null
	private needsReload = false

	constructor(initialEpoch: number | null = null) {
		this.currentEpoch = initialEpoch
	}

	get epoch(): number | null {
		return this.currentEpoch
	}

	get needsFullReload(): boolean {
		return this.needsReload
	}

	observeResponse(response: Pick<Response, 'headers'>): boolean {
		const raw = response.headers.get(PLUGIN_EPOCH_HEADER)
		if (!raw) return this.needsReload
		const parsed = Number(raw)
		if (!Number.isSafeInteger(parsed) || parsed <= 0) return this.needsReload
		if (this.currentEpoch === null) {
			this.currentEpoch = parsed
			return this.needsReload
		}
		if (parsed !== this.currentEpoch) {
			this.currentEpoch = parsed
			this.needsReload = true
		}
		return this.needsReload
	}
}

export {
	collectWebPluginPages,
	findPluginPageConflicts,
	matchPluginPage,
	type MatchedPluginPage,
	type PluginPageConflict,
	type RegisteredWebPluginPage,
} from './pages.ts'
export {
	findWebPluginPackages,
	pluxumWebPluginsVite,
	WEB_PLUGINS_MODULE_ID,
	webPluginsModuleSource,
	type PluxumWebPluginsViteOptions,
	type WebPluginPackage,
} from './plugins-vite.ts'

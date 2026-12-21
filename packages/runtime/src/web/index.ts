import { FRONTEND_SHARED_MODULES } from '@pluxum/sdk/web'
import { createRequire } from 'node:module'
import { resolve as pathResolve } from 'node:path'
import type { Plugin as VitePlugin } from 'vite'
import { PLUGIN_EPOCH_HEADER } from '../http/constants.ts'

const VIRTUAL_SHARED_PREFIX = '\0pluxum-shared:'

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
	return `export * from ${JSON.stringify(specifier)};\n`
}

export interface ImportMapData {
	readonly imports: Readonly<Record<string, string>>
}

export interface PluxumSharedModulesViteOptions {
	readonly modules?: readonly string[]
	readonly manifestFileName?: string
	readonly publicBase?: string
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

/**
 * Emits one chunk per shared frontend module, with every export of that module, and
 * `pluxum-importmap.json` naming them, in the client production build. The host's own code uses the
 * same modules, so a plugin gets the host's React. Development needs none of it: there Vite serves
 * plugins and resolves their imports like the host's.
 */
export function pluxumSharedModulesVite(options: PluxumSharedModulesViteOptions = {}): VitePlugin {
	const modules = options.modules ?? FRONTEND_SHARED_MODULES
	const manifestFileName = options.manifestFileName ?? 'pluxum-importmap.json'
	const publicBase = withTrailingSlash(options.publicBase ?? '/')
	let root = process.cwd()

	return {
		name: 'pluxum:shared-modules',
		apply: 'build',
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
			const missing = modules.filter((specifier) => imports[specifier] === undefined)
			if (missing.length > 0) this.error(`No shared chunk was built for ${missing.join(', ')}`)
			this.emitFile({
				type: 'asset',
				fileName: manifestFileName,
				source: `${JSON.stringify({ imports }, null, 2)}\n`,
			})
		},
	}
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

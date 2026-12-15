import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin as VitePlugin } from 'vite'

/** Virtual module the host imports to load built-in plugins' `./web` entries on demand. */
export const WEB_PLUGINS_MODULE_ID = 'virtual:pluxum/web-plugins'
const RESOLVED_ID = `\0${WEB_PLUGINS_MODULE_ID}`

export interface WebPluginPackage {
	readonly pluginId: string
	readonly specifier: string
}

export interface PluxumWebPluginsViteOptions {
	/** Workspace packages to scan; those whose package.json exports `./web` become loadable. */
	readonly packages: readonly string[]
	/** Directory whose node_modules holds the packages (the app root). Defaults to Vite's root. */
	readonly root?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads each package.json (no plugin code runs) and keeps those with a `./web` export. */
export function findWebPluginPackages(
	packages: readonly string[],
	root: string,
): WebPluginPackage[] {
	const found: WebPluginPackage[] = []
	for (const name of packages) {
		let manifest: unknown
		try {
			manifest = JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8'))
		} catch {
			continue
		}
		if (!isRecord(manifest) || !isRecord(manifest.exports) || !('./web' in manifest.exports)) {
			continue
		}
		const pluxum = manifest.pluxum
		const pluginId = isRecord(pluxum) && typeof pluxum.id === 'string' ? pluxum.id : undefined
		if (pluginId === undefined) continue
		found.push({ pluginId, specifier: `${name}/web` })
	}
	return found.toSorted((a, b) => a.pluginId.localeCompare(b.pluginId))
}

/** Source of the virtual module: `webPluginLoaders[pluginId]()` imports that plugin's web entry. */
export function webPluginsModuleSource(packages: readonly WebPluginPackage[]): string {
	const entries = packages.map(
		(pkg) => `\t${JSON.stringify(pkg.pluginId)}: () => import(${JSON.stringify(pkg.specifier)}),`,
	)
	return `export const webPluginLoaders = {\n${entries.join('\n')}\n}\n`
}

export function pluxumWebPluginsVite(options: PluxumWebPluginsViteOptions): VitePlugin {
	let root = options.root ?? process.cwd()
	return {
		name: 'pluxum:web-plugins',
		configResolved(config) {
			root = options.root ?? config.root
		},
		resolveId(id) {
			return id === WEB_PLUGINS_MODULE_ID ? RESOLVED_ID : null
		},
		load(id) {
			if (id !== RESOLVED_ID) return null
			return webPluginsModuleSource(findWebPluginPackages(options.packages, root))
		},
	}
}

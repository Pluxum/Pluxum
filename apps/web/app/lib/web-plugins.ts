// Plugins' web entries: the built-in packages' `./web` (see `pluxumWebPluginsVite`) and the
// frontends of installed plugins. The server loads them before the first render and the browser
// before hydration, so both render the same plugin components.
import { isWebPluginModule, type WebPluginModule, type WebPluginSpec } from '@pluxum/sdk/web'
import { webPluginLoaders } from 'virtual:pluxum/web-plugins'

const specs = new Map<string, WebPluginSpec>()
let loading: Promise<void> | null = null

async function loadOne(id: string, load: () => Promise<unknown>): Promise<unknown> {
	try {
		return await load()
	} catch (error) {
		// A plugin whose web entry fails to load leaves its slots empty; the forum still renders.
		console.error(`Failed to load built-in web plugin "${id}"`, error)
		return null
	}
}

/** Loads every built-in web entry once per process (server) or page (browser). */
export function loadWebPlugins(): Promise<void> {
	loading ??= (async () => {
		const modules = await Promise.all(
			Object.entries(webPluginLoaders).map(([id, load]) => loadOne(id, load)),
		)
		for (const module of modules) {
			if (!isWebPluginModule(module)) continue
			for (const [extId, spec] of Object.entries(module.webPlugins)) {
				// The first package to claim an extension ID keeps it.
				if (!specs.has(extId)) specs.set(extId, spec)
			}
		}
	})()
	return loading
}

const INSTALLED = Symbol.for('pluxum.installedWebPlugins')

/**
 * Sets where the web modules of installed plugins come from. It is a function because the set
 * changes while the server runs, and global because the server entry and the routes may be separate
 * instances of this module.
 */
export function setInstalledWebPlugins(source: () => readonly unknown[]): void {
	Reflect.set(globalThis, INSTALLED, source)
}

function installedModules(): WebPluginModule[] {
	const source: unknown = Reflect.get(globalThis, INSTALLED)
	const modules: unknown = typeof source === 'function' ? source() : []
	return Array.isArray(modules) ? modules.filter(isWebPluginModule) : []
}

/** The web spec of a running extension (`UiSlotDto.extId`), once loaded. */
export function webPluginSpec(extId: string): WebPluginSpec | undefined {
	return (
		specs.get(extId) ??
		installedModules().find((module) => Object.hasOwn(module.webPlugins, extId))?.webPlugins[extId]
	)
}

/** Every loaded spec, by extension ID. A built-in keeps its ID over an installed plugin. */
export function webPluginSpecs(): ReadonlyMap<string, WebPluginSpec> {
	const installed = installedModules()
	if (installed.length === 0) return specs
	const all = new Map(specs)
	for (const module of installed) {
		for (const [extId, spec] of Object.entries(module.webPlugins)) {
			if (!all.has(extId)) all.set(extId, spec)
		}
	}
	return all
}

/** Adds a spec outside the built-in packages' `./web` entries. The first claim on an ID wins. */
export function registerWebPlugin(extId: string, spec: WebPluginSpec): void {
	if (!specs.has(extId)) specs.set(extId, spec)
}

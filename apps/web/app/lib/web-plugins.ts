// Built-in plugins' `./web` entries (see `pluxumWebPluginsVite`). The server loads them before the
// first render and the browser before hydration, so both render the same plugin components.
import { isWebPluginModule, type WebPluginSpec } from '@pluxum/sdk/web'
import { webPluginLoaders } from 'virtual:pluxum/web-plugins'

const specs = new Map<string, WebPluginSpec>()
let loading: Promise<void> | null = null

async function loadOne(load: () => Promise<unknown>): Promise<unknown> {
	try {
		return await load()
	} catch {
		// A plugin whose web entry fails to load leaves its slots empty; the forum still renders.
		return null
	}
}

/** Loads every built-in web entry once per process (server) or page (browser). */
export function loadWebPlugins(): Promise<void> {
	loading ??= (async () => {
		const modules = await Promise.all(Object.values(webPluginLoaders).map(loadOne))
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

/** The web spec of a running extension (`UiSlotDto.extId`), once loaded. */
export function webPluginSpec(extId: string): WebPluginSpec | undefined {
	return specs.get(extId)
}

/** Every loaded spec, by extension ID. */
export function webPluginSpecs(): ReadonlyMap<string, WebPluginSpec> {
	return specs
}

/**
 * Adds a spec outside the built-in packages' `./web` entries (installed plugins, tests). The
 * first claim on an extension ID wins, as in `loadWebPlugins`.
 */
export function registerWebPlugin(extId: string, spec: WebPluginSpec): void {
	if (!specs.has(extId)) specs.set(extId, spec)
}

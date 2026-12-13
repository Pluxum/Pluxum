import type { RegisteredWebPluginEntry } from '@pluxum/sdk/web'

export interface ExternalWebAssetDescriptor {
	readonly id: string
	readonly version: string
	readonly clientUrl: string
	readonly cssUrl?: string
}

const WEB_PLUGINS_SYMBOL = Symbol.for('pluxum.p0.webPlugins')
const EXT_ASSETS_SYMBOL = Symbol.for('pluxum.p0.externalWebAssets')

export function getRegisteredWebPlugins(): readonly RegisteredWebPluginEntry[] {
	const value = Reflect.get(globalThis, WEB_PLUGINS_SYMBOL)
	if (!Array.isArray(value)) return []
	return value
}

export function setRegisteredWebPlugins(plugins: readonly RegisteredWebPluginEntry[]): void {
	Reflect.set(globalThis, WEB_PLUGINS_SYMBOL, Object.freeze([...plugins]))
}

export function setWindowExternalWebAssets(assets: readonly ExternalWebAssetDescriptor[]): void {
	Reflect.set(globalThis, EXT_ASSETS_SYMBOL, Object.freeze([...assets]))
}

export function getWindowExternalWebAssets(): readonly ExternalWebAssetDescriptor[] {
	const value = Reflect.get(globalThis, EXT_ASSETS_SYMBOL)
	if (!Array.isArray(value)) return []
	return value
}

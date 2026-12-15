// Built by pluxumWebPluginsVite (@pluxum/runtime/web): one lazy import per built-in plugin
// package that exports `./web`, keyed by plugin ID.
declare module 'virtual:pluxum/web-plugins' {
	export const webPluginLoaders: Readonly<Record<string, () => Promise<unknown>>>
}

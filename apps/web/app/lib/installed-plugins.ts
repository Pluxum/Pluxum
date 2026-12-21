// The browser half of installed plugins' frontends: the page names their modules in <head>.
import { setInstalledWebPlugins } from './web-plugins'

/** A plugin that never finishes loading must not keep the forum from becoming interactive. */
export const PLUGIN_LOAD_TIMEOUT_MS = 10_000

async function loadModule(link: HTMLLinkElement): Promise<unknown> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`Not loaded within ${PLUGIN_LOAD_TIMEOUT_MS} ms`)),
			PLUGIN_LOAD_TIMEOUT_MS,
		)
	})
	try {
		return await Promise.race([import(/* @vite-ignore */ link.href), timeout])
	} catch (error) {
		// Its slots stay empty; the forum and the other plugins go on.
		console.error(`[pluxum] Plugin "${link.dataset.pluxumPlugin}" failed to load`, error)
		return null
	} finally {
		clearTimeout(timer)
	}
}

/** Loads the frontends of the installed plugins this page was rendered with. */
export async function loadInstalledWebPlugins(): Promise<void> {
	const links = document.querySelectorAll<HTMLLinkElement>('link[data-pluxum-plugin]')
	const modules = await Promise.all([...links].map(loadModule))
	setInstalledWebPlugins(() => modules)
}

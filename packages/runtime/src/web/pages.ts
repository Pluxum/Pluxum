// Plugin page matching. Kept apart from `./index.ts` (which reaches for Node and Vite) so the
// browser bundle can import it: the host matches pages on the server to dispatch them and in
// the browser to revalidate their lists.
import type { WebPluginPageSpec, WebPluginSpec } from '@pluxum/sdk/web'
import { matchPath } from 'react-router'

export interface RegisteredWebPluginPage {
	readonly pluginId: string
	readonly page: WebPluginPageSpec
}

export interface MatchedPluginPage {
	readonly pluginId: string
	readonly page: WebPluginPageSpec
	readonly params: Readonly<Record<string, string | undefined>>
	readonly listPath: string | null
	readonly detailThreadId: string | null
}

function normalizePathname(pathname: string): string {
	if (pathname.length > 1 && pathname.endsWith('/')) {
		return pathname.slice(0, -1)
	}
	return pathname || '/'
}

/**
 * Resolves the active plugin page using React Router `matchPath`, including nested `t/:id`
 * thread details when the plugin page declares `list: true`.
 */
export function matchPluginPage(
	pathname: string,
	pages: readonly RegisteredWebPluginPage[],
): MatchedPluginPage | null {
	const cleanPath = normalizePathname(pathname)

	for (const entry of pages) {
		const pagePattern = normalizePathname(entry.page.path)
		const directMatch = matchPath({ path: pagePattern, end: true }, cleanPath)
		if (directMatch) {
			return {
				pluginId: entry.pluginId,
				page: entry.page,
				params: directMatch.params,
				listPath: entry.page.list === true ? cleanPath : null,
				detailThreadId: null,
			}
		}

		if (entry.page.list === true) {
			const detailPattern = pagePattern === '/' ? '/t/:id' : `${pagePattern}/t/:id`
			const detailMatch = matchPath({ path: detailPattern, end: true }, cleanPath)
			if (detailMatch) {
				const listIdx = cleanPath.lastIndexOf('/t/')
				const listPath = listIdx > 0 ? cleanPath.slice(0, listIdx) : '/'
				const threadId = typeof detailMatch.params.id === 'string' ? detailMatch.params.id : null
				return {
					pluginId: entry.pluginId,
					page: entry.page,
					params: detailMatch.params,
					listPath,
					detailThreadId: threadId,
				}
			}
		}
	}

	return null
}

export function collectWebPluginPages(
	plugins: readonly { readonly id: string; readonly spec: WebPluginSpec }[],
): readonly RegisteredWebPluginPage[] {
	const pages: RegisteredWebPluginPage[] = []
	for (const plugin of plugins) {
		for (const page of plugin.spec.pages ?? []) {
			pages.push({ pluginId: plugin.id, page })
		}
	}
	return pages
}

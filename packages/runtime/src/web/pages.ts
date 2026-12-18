// Plugin page matching. Kept apart from `./index.ts` (which reaches for Node and Vite) so the
// browser bundle can import it: the host matches pages on the server to dispatch them and in
// the browser to revalidate their lists.
import type { WebPluginPageDetailSpec, WebPluginPageSpec, WebPluginSpec } from '@pluxum/sdk/web'
import { matchPath } from 'react-router'

export interface RegisteredWebPluginPage {
	readonly pluginId: string
	readonly page: WebPluginPageSpec
}

/** The page's own detail (`WebPluginPageSpec.detail`) a URL opened. */
export interface MatchedPluginPageDetail {
	readonly spec: WebPluginPageDetailSpec
	/** The page path's parameters and the detail path's. */
	readonly params: Readonly<Record<string, string | undefined>>
}

export interface MatchedPluginPage {
	readonly pluginId: string
	readonly page: WebPluginPageSpec
	/** The page path's parameters (a detail's own are in `detail.params`). */
	readonly params: Readonly<Record<string, string | undefined>>
	readonly listPath: string | null
	readonly detailThreadId: string | null
	/** The URL of the page itself: the one a `detail` or a thread detail belongs to. */
	readonly pagePath: string
	readonly detail: MatchedPluginPageDetail | null
}

/** Most segments of a page path, or of a page path with its detail; see `PLUGIN_PAGE_DEPTH` in apps/web. */
const MAX_SEGMENTS = 4

function segmentsOf(pattern: string): string[] {
	return pattern.split('/').filter((segment) => segment !== '')
}

/** Whether a page's `detail` can be served: a plain page, a path the routes reach, never `t/…`. */
function servesDetail(page: WebPluginPageSpec): page is WebPluginPageSpec & {
	readonly detail: WebPluginPageDetailSpec
} {
	if (page.detail === undefined || page.list === true) return false
	const detail = segmentsOf(page.detail.path)
	return (
		detail.length > 0 &&
		detail[0] !== 't' &&
		segmentsOf(page.path).length + detail.length <= MAX_SEGMENTS
	)
}

function normalizePathname(pathname: string): string {
	if (pathname.length > 1 && pathname.endsWith('/')) {
		return pathname.slice(0, -1)
	}
	return pathname || '/'
}

/**
 * Resolves the active plugin page using React Router `matchPath`, including nested `t/:id`
 * thread details when the plugin page declares `list: true`. A page's own `detail` is tried only
 * after every page's own path (and thread detail) failed to claim the URL, so a detail never
 * takes a URL another page serves.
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
				pagePath: cleanPath,
				detail: null,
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
					pagePath: listPath,
					detail: null,
				}
			}
		}
	}

	for (const entry of pages) {
		if (!servesDetail(entry.page)) continue
		const pagePattern = normalizePathname(entry.page.path)
		const detailPattern = `${pagePattern === '/' ? '' : pagePattern}/${entry.page.detail.path.replace(/^\//, '')}`
		const detailMatch = matchPath({ path: detailPattern, end: true }, cleanPath)
		const pageMatch = matchPath({ path: pagePattern, end: false }, cleanPath)
		if (detailMatch && pageMatch) {
			return {
				pluginId: entry.pluginId,
				page: entry.page,
				params: pageMatch.params,
				listPath: null,
				detailThreadId: null,
				pagePath: pageMatch.pathnameBase,
				detail: { spec: entry.page.detail, params: detailMatch.params },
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

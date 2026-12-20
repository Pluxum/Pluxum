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

/** Whether a page's own path can be routed: at most `MAX_SEGMENTS` segments. */
function servesPage(page: WebPluginPageSpec): boolean {
	return segmentsOf(page.path).length <= MAX_SEGMENTS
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
	return pathname.replace(/\/+$/, '') || '/'
}

function detailPatternOf(pagePattern: string, detail: WebPluginPageDetailSpec): string {
	return `${pagePattern === '/' ? '' : pagePattern}/${detail.path.replace(/^\/+/, '')}`
}

/** Static segment > dynamic `:param` > optional / splat. */
function segmentScore(segment: string): number {
	if (segment === '*' || segment.endsWith('?')) return 1
	if (segment.startsWith(':')) return 2
	return 3
}

/**
 * Orders two patterns by specificity: the first segment where they differ decides (a static
 * segment beats a dynamic one), then the longer pattern wins. Negative when `a` is more specific.
 */
function compareSpecificity(a: string, b: string): number {
	const left = segmentsOf(a)
	const right = segmentsOf(b)
	const shared = Math.min(left.length, right.length)
	for (let at = 0; at < shared; at++) {
		const diff = segmentScore(right[at] ?? '') - segmentScore(left[at] ?? '')
		if (diff !== 0) return diff
	}
	return right.length - left.length
}

interface PageCandidate {
	readonly entry: RegisteredWebPluginPage
	readonly pattern: string
	readonly kind: 'page' | 'thread'
}

interface DetailCandidate {
	readonly entry: RegisteredWebPluginPage
	readonly detail: WebPluginPageDetailSpec
	readonly pagePattern: string
	readonly pattern: string
}

interface MatchPlan {
	readonly pages: readonly PageCandidate[]
	readonly details: readonly DetailCandidate[]
}

const planCache = new WeakMap<readonly RegisteredWebPluginPage[], MatchPlan>()

function planOf(pages: readonly RegisteredWebPluginPage[]): MatchPlan {
	const cached = planCache.get(pages)
	if (cached) return cached
	const pageCandidates: PageCandidate[] = []
	const detailCandidates: DetailCandidate[] = []
	for (const entry of pages) {
		if (!servesPage(entry.page)) continue
		const pagePattern = normalizePathname(entry.page.path)
		pageCandidates.push({ entry, pattern: pagePattern, kind: 'page' })
		if (entry.page.list === true) {
			const threadPattern = pagePattern === '/' ? '/t/:id' : `${pagePattern}/t/:id`
			pageCandidates.push({ entry, pattern: threadPattern, kind: 'thread' })
		}
		if (servesDetail(entry.page)) {
			detailCandidates.push({
				entry,
				detail: entry.page.detail,
				pagePattern,
				pattern: detailPatternOf(pagePattern, entry.page.detail),
			})
		}
	}
	// `toSorted` is stable, so equally specific patterns keep the order plugins declared them in.
	const plan: MatchPlan = {
		pages: pageCandidates.toSorted((a, b) => compareSpecificity(a.pattern, b.pattern)),
		details: detailCandidates.toSorted((a, b) => compareSpecificity(a.pattern, b.pattern)),
	}
	planCache.set(pages, plan)
	return plan
}

/**
 * Resolves the active plugin page using React Router `matchPath`, including nested `t/:id`
 * thread details when the plugin page declares `list: true`. A page's own `detail` is tried only
 * after every page's own path (and thread detail) failed to claim the URL, so a detail never
 * takes a URL another page serves. Within each pass the most specific pattern wins (a static
 * segment beats a `:param`), whatever order the plugins declared their pages in.
 */
export function matchPluginPage(
	pathname: string,
	pages: readonly RegisteredWebPluginPage[],
): MatchedPluginPage | null {
	const cleanPath = normalizePathname(pathname)
	const plan = planOf(pages)

	for (const candidate of plan.pages) {
		const { entry } = candidate
		const match = matchPath({ path: candidate.pattern, end: true }, cleanPath)
		if (!match) continue
		if (candidate.kind === 'page') {
			return {
				pluginId: entry.pluginId,
				page: entry.page,
				params: match.params,
				listPath: entry.page.list === true ? cleanPath : null,
				detailThreadId: null,
				pagePath: cleanPath,
				detail: null,
			}
		}
		const listIdx = cleanPath.lastIndexOf('/t/')
		const listPath = listIdx > 0 ? cleanPath.slice(0, listIdx) : '/'
		const threadId = typeof match.params.id === 'string' ? match.params.id : null
		return {
			pluginId: entry.pluginId,
			page: entry.page,
			params: match.params,
			listPath,
			detailThreadId: threadId,
			pagePath: listPath,
			detail: null,
		}
	}

	for (const candidate of plan.details) {
		const detailMatch = matchPath({ path: candidate.pattern, end: true }, cleanPath)
		if (!detailMatch) continue
		const pageMatch = matchPath({ path: candidate.pagePattern, end: false }, cleanPath)
		if (!pageMatch) continue
		return {
			pluginId: candidate.entry.pluginId,
			page: candidate.entry.page,
			params: pageMatch.params,
			listPath: null,
			detailThreadId: null,
			pagePath: pageMatch.pathnameBase,
			detail: { spec: candidate.detail, params: detailMatch.params },
		}
	}

	return null
}

export type PluginPageConflictKind = 'duplicate-path' | 'detail-param-overlap'

export interface PluginPageConflict {
	readonly kind: PluginPageConflictKind
	/** The pattern with parameter names erased (`/tags/:`), or the page path for a param overlap. */
	readonly pattern: string
	/** The plugins involved, in declaration order. */
	readonly pluginIds: readonly string[]
	readonly message: string
}

function shapeOf(pattern: string): string {
	const shape = segmentsOf(pattern)
		.map((segment) => (segment.startsWith(':') ? (segment.endsWith('?') ? ':?' : ':') : segment))
		.join('/')
	return `/${shape}`
}

function paramNamesOf(pattern: string): string[] {
	return segmentsOf(pattern)
		.filter((segment) => segment.startsWith(':'))
		.map((segment) => segment.slice(1).replace(/\?$/, ''))
}

/**
 * Finds page declarations that clash: two pages with the same path pattern (parameter names
 * aside), which leaves the winner to declaration order, and a `detail` that reuses a parameter
 * name of its page's path, whose value the detail's would shadow.
 */
export function findPluginPageConflicts(
	pages: readonly RegisteredWebPluginPage[],
): readonly PluginPageConflict[] {
	const conflicts: PluginPageConflict[] = []
	const byShape = new Map<string, RegisteredWebPluginPage[]>()
	for (const entry of pages) {
		const shape = shapeOf(normalizePathname(entry.page.path))
		const bucket = byShape.get(shape)
		if (bucket) bucket.push(entry)
		else byShape.set(shape, [entry])

		if (entry.page.detail !== undefined) {
			const pageParams = new Set(paramNamesOf(entry.page.path))
			const shared = paramNamesOf(entry.page.detail.path).filter((name) => pageParams.has(name))
			if (shared.length > 0) {
				conflicts.push({
					kind: 'detail-param-overlap',
					pattern: entry.page.path,
					pluginIds: [entry.pluginId],
					message: `Plugin "${entry.pluginId}" page "${entry.page.path}" detail "${entry.page.detail.path}" reuses parameter name(s) ${shared.map((name) => `"${name}"`).join(', ')}`,
				})
			}
		}
	}
	for (const [shape, entries] of byShape) {
		if (entries.length < 2) continue
		const pluginIds = entries.map((entry) => entry.pluginId)
		conflicts.push({
			kind: 'duplicate-path',
			pattern: shape,
			pluginIds,
			message: `Plugin pages declare the same path "${shape}": ${entries
				.map((entry) => `"${entry.pluginId}" (${entry.page.path})`)
				.join(', ')}; the first declared wins`,
		})
	}
	return conflicts
}

export interface CollectWebPluginPagesOptions {
	/** Called once per clash `findPluginPageConflicts` reports. */
	readonly onConflict?: (conflict: PluginPageConflict) => void
}

export function collectWebPluginPages(
	plugins: readonly { readonly id: string; readonly spec: WebPluginSpec }[],
	options: CollectWebPluginPagesOptions = {},
): readonly RegisteredWebPluginPage[] {
	const pages: RegisteredWebPluginPage[] = []
	for (const plugin of plugins) {
		for (const page of plugin.spec.pages ?? []) {
			pages.push({ pluginId: plugin.id, page })
		}
	}
	if (options.onConflict) {
		for (const conflict of findPluginPageConflicts(pages)) options.onConflict(conflict)
	}
	return pages
}

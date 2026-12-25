import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { isDetailPath, LIST_PAGE_PARAM } from '@pluxum/ui'

/**
 * The stage: one interaction model shared by every forum page.
 *
 * A route joins the stage by exporting `handle = defineStage(...)` with one of three layers:
 *
 *   page    a standalone page (home, notifications, moderation). Depth 0. A page may ask for the
 *           category column (`nav`), as the home page does.
 *   list    a list of threads that can open one beside it (category, search, profile). Depth 1.
 *   detail  what a list opens in its detail pane (a thread, the new-thread form). Depth 2.
 *
 * A detail route is mounted as a child of its list route (`<list>/t/:id`), so the list stays
 * mounted, keeps its scroll and skips refetching while details switch. Everything the shell, the
 * panes, the mobile bars and the motion need (depth, close link, detail links, which panes show)
 * is derived here from the matched handles and the URL, never from per-page path checks.
 *
 * Pure module: no React, so loaders, `shouldRevalidate` and tests can use it.
 */

export { isDetailPath, LIST_PAGE_PARAM }

export type StageDepth = 0 | 1 | 2

export type StagePageSpec = Readonly<{
	layer: 'page'
	/** Shows the category column beside the page, so the page is a pane of the same frame. */
	nav?: boolean
	/** With `nav`: fills the pane (up to a generous cap) instead of the reading column. */
	wide?: boolean
	/** With `nav`: the page draws a second column of its own (`SidePanes`) and scrolls its panes. */
	aside?: boolean
	/** With `aside`, inside another page's frame: the page has a column too, beside the frame's own. */
	nested?: boolean
	/** With `aside`: a detail sub-page is open beside the column (e.g. `/market/p/:id`). */
	detail?: boolean
}>

export type StageListSpec = Readonly<{
	layer: 'list'
	/** Shows the category column beside the list, at depth 1 and 2 alike. */
	nav?: boolean
	/**
	 * Query parameters that define the list (filters, the search query). They are carried into
	 * detail links and back, and a change to any of them reloads the list. The list page
	 * (`LIST_PAGE_PARAM`) is always carried.
	 */
	carry?: readonly string[]
	/**
	 * Where the list stands on its own, when that is another page (the overview, which is more than
	 * its feed): closing a detail leads there, with the same carried parameters and page.
	 */
	standsAt?: string
	/** Label of the mobile "back to list" control, a whole message: 返回列表 / 返回结果. */
	backLabel: MessageDescriptor
}>

export type StageDetailSpec = Readonly<{ layer: 'detail' }>

export type StageSpec = StagePageSpec | StageListSpec | StageDetailSpec

/** Declares how a route takes part in the stage; export the result as the route's `handle`. */
export function defineStage<const T extends StageSpec>(spec: T): Readonly<{ stage: T }> {
	return { stage: spec }
}

export type StageMatch = Readonly<{
	id: string
	pathname: string
	handle: unknown
	loaderData?: unknown
}>

/**
 * `handle` of a route whose stage spec is not known until it loads (a plugin's page): its loader
 * returns the spec as `stage`, in the same shape `defineStage` produces.
 */
export const stageFromLoader = { stageFromLoader: true } as const

export type ResolvedStage = Readonly<{
	depth: StageDepth
	/** Whether the category navigation shows. */
	nav: boolean
	/** The page fills its pane instead of the reading column (page layer only). */
	wide: boolean
	/** The page draws its own second column and panes (page layer only). */
	aside: boolean
	/** The page inside that frame draws a further column and scrolls its own panes. */
	nested: boolean
	/** A detail sub-page is open beside a page's own column (`aside` + `detail`). */
	pageDetail: boolean
	/** Desktop renders full height with panes that scroll on their own. */
	split: boolean
	/** The list without any detail: where closing a detail goes. */
	listHref: string | null
	/** Pathname of the list, the base for detail links. */
	listPath: string | null
	backLabel: MessageDescriptor
	/** Identity of the list content: changes when its path, filters or page change. */
	listKey: string | null
	/** Identity of the open detail (pathname without query), null at depth < 2. */
	detailKey: string | null
}>

function isStageSpec(value: unknown): value is StageSpec {
	if (typeof value !== 'object' || value === null || !('layer' in value)) return false
	return value.layer === 'page' || value.layer === 'list' || value.layer === 'detail'
}

function specOf(match: StageMatch): StageSpec | undefined {
	const { handle, loaderData } = match
	if (typeof handle !== 'object' || handle === null) return undefined
	if ('stage' in handle) return isStageSpec(handle.stage) ? handle.stage : undefined
	if (!('stageFromLoader' in handle) || handle.stageFromLoader !== true) return undefined
	if (typeof loaderData !== 'object' || loaderData === null || !('stage' in loaderData)) {
		return undefined
	}
	return isStageSpec(loaderData.stage) ? loaderData.stage : undefined
}

function trimSlash(pathname: string): string {
	return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
}

function parsePositivePage(raw: string | null): number {
	return raw !== null && /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : 1
}

/**
 * The 1-based page of the list: `?cpage=` wherever it appears, or the plain `?page=` while no
 * detail is open (a list on its own paginates with `?page=`, as old links do).
 */
export function listPageOf(url: URL, detailOpen: boolean): number {
	if (url.searchParams.has(LIST_PAGE_PARAM)) {
		return parsePositivePage(url.searchParams.get(LIST_PAGE_PARAM))
	}
	return detailOpen ? 1 : parsePositivePage(url.searchParams.get('page'))
}

/**
 * The page path a loader or action request stands for. Client navigations fetch `<path>.data`
 * (and `/_root.data` for `/`), and `request.url` keeps that suffix, so a redirect built from it
 * would send the browser to a `.data` URL that matches no thread.
 */
export function pagePathOf(url: URL): string {
	if (url.pathname === '/_root.data') return '/'
	return url.pathname.replace(/\.data$/, '')
}

/** The list a detail pathname belongs to: `/search/t/7` → `/search`, `/c/a/new` → `/c/a`. */
export function listPathOf(pathname: string): string {
	return trimSlash(pathname).replace(/\/(?:t\/[^/]+|new)$/, '') || '/'
}

/** Query string that identifies the list: its carried parameters and its page. */
function listQuery(
	url: URL,
	carry: readonly string[],
	detailOpen = isDetailPath(url.pathname),
	pageParam = LIST_PAGE_PARAM,
): string {
	const params = new URLSearchParams()
	for (const name of carry) {
		const value = url.searchParams.get(name)
		if (value !== null && value !== '') params.set(name, value)
	}
	const page = listPageOf(url, detailOpen)
	if (page > 1) params.set(pageParam, String(page))
	const query = params.toString()
	return query === '' ? '' : `?${query}`
}

/** Computes the stage from the matched routes (outermost first) and the current URL. */
export function resolveStage(matches: readonly StageMatch[], url: URL): ResolvedStage {
	let list: { match: StageMatch; spec: StageListSpec } | undefined
	let detail: StageMatch | undefined
	let page: StagePageSpec | undefined
	for (const match of matches) {
		const spec = specOf(match)
		if (spec === undefined) continue
		if (spec.layer === 'list') list = { match, spec }
		else if (spec.layer === 'detail') detail = match
		// A page nested in another's frame (a plugin's page in the admin area) keeps that frame's column.
		else page = page?.aside === true ? { ...spec, aside: true } : spec
	}

	if (list === undefined) {
		return {
			depth: 0,
			nav: page?.nav === true,
			wide: page?.wide === true,
			aside: page?.nav === true && page.aside === true,
			nested: page?.nav === true && page.nested === true,
			pageDetail: page?.nav === true && page.aside === true && page.detail === true,
			split: page?.nav === true,
			listHref: null,
			listPath: null,
			backLabel: msg`返回`,
			listKey: null,
			detailKey: null,
		}
	}

	const carry = list.spec.carry ?? []
	const listPath = trimSlash(list.match.pathname)
	const query = listQuery(url, carry, detail !== undefined)
	const depth: StageDepth = detail === undefined ? 1 : 2
	return {
		depth,
		nav: list.spec.nav === true,
		wide: false,
		aside: false,
		nested: false,
		pageDetail: false,
		split: true,
		listHref:
			list.spec.standsAt === undefined
				? `${listPath}${query}`
				: `${list.spec.standsAt}${listQuery(url, carry, detail !== undefined, 'page')}`,
		listPath,
		backLabel: list.spec.backLabel,
		listKey: `${listPath}${query}`,
		detailKey: detail === undefined ? null : trimSlash(url.pathname),
	}
}

/**
 * Link that opens thread `threadRef` in the detail pane of the current list.
 * When `postRef` is a 1-based floor number past the first, it sets `?floor=`, which the thread
 * page turns into the page that shows it, or links to `/t/<threadRef>/<floor>` when no list is
 * active.
 */
export function stageDetailHref(
	stage: Pick<ResolvedStage, 'listPath' | 'listKey'>,
	threadRef: string,
	postRef?: string | number,
): string {
	const floor =
		typeof postRef === 'number' && Number.isSafeInteger(postRef) && postRef >= 1
			? postRef
			: undefined
	const hash = postRef === undefined ? '' : `#post-${postRef}`
	if (stage.listPath === null || stage.listKey === null) {
		return floor !== undefined && floor > 1 ? `/t/${threadRef}/${floor}` : `/t/${threadRef}${hash}`
	}
	const base = stage.listPath === '/' ? '' : stage.listPath
	const query = stage.listKey.slice(stage.listPath.length)
	if (floor !== undefined && floor > 1) {
		const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query)
		params.set('floor', String(floor))
		return `${base}/t/${threadRef}?${params.toString()}${hash}`
	}
	return `${base}/t/${threadRef}${query}${hash}`
}

const inAdmin = (path: string) => path === '/admin' || path.startsWith('/admin/')

/** Admin subroutes share the same page frame, even when switching sections. */
export function pageMotion(from: string, to: string): 'admin' | 'page' | 'none' {
	if (inAdmin(from) && inAdmin(to)) return 'admin'
	return from === to ? 'none' : 'page'
}
/** `tab`: the same list under another of its own tabs (`?tab=`); only what is under the tabs moves. */
export type StageMotion = 'push' | 'pop' | 'detail' | 'list' | 'tab' | ReturnType<typeof pageMotion>

/** Whether two list keys are the same list but for its `tab` parameter. */
export function onlyTabChanged(from: string | null, to: string | null): boolean {
	if (from === null || to === null || from === to) return false
	const a = new URL(from, 'http://stage.local')
	const b = new URL(to, 'http://stage.local')
	if (a.pathname !== b.pathname || a.searchParams.get('tab') === b.searchParams.get('tab')) {
		return false
	}
	a.searchParams.delete('tab')
	b.searchParams.delete('tab')
	a.searchParams.sort()
	b.searchParams.sort()
	return a.search === b.search
}

/** Effective depth for stage transitions: an open page detail (`pageDetail`) sits at depth 2. */
export function motionDepth(
	stage: Pick<ResolvedStage, 'depth'> & { pageDetail?: boolean },
): StageDepth {
	return stage.pageDetail === true ? 2 : stage.depth
}

export function stageMotion(
	from: Pick<ResolvedStage, 'depth' | 'listKey' | 'detailKey'> & { pageDetail?: boolean },
	to: Pick<ResolvedStage, 'depth' | 'listKey' | 'detailKey'> & { pageDetail?: boolean },
): StageMotion {
	const fromDepth = motionDepth(from)
	const toDepth = motionDepth(to)
	if (toDepth > fromDepth) return 'push'
	if (toDepth < fromDepth) return 'pop'
	if (onlyTabChanged(from.listKey, to.listKey)) return 'tab'
	if (from.listKey !== to.listKey) {
		return from.pageDetail !== to.pageDetail ? 'detail' : 'list'
	}
	if (from.detailKey !== to.detailKey) return 'detail'
	return 'none'
}

/**
 * `shouldRevalidate` for a list route: switching or paginating details inside the same list keeps
 * the list as it is; a change of the list's path, carried parameters or page, any write action
 * and an explicit `revalidate()` reload it. Theme and extension actions never do.
 */
export function listShouldRevalidate(carry: readonly string[] = []) {
	return (args: {
		currentUrl: URL
		nextUrl: URL
		formMethod?: string
		formAction?: string
		defaultShouldRevalidate: boolean
	}): boolean => {
		const { currentUrl, nextUrl, formMethod, formAction, defaultShouldRevalidate } = args
		if (formAction?.startsWith('/ext/') === true) return false
		const sameUrl =
			currentUrl.pathname === nextUrl.pathname &&
			currentUrl.search === nextUrl.search &&
			currentUrl.hash === nextUrl.hash
		if (!formMethod && sameUrl) return defaultShouldRevalidate
		if (formMethod && formMethod !== 'GET') return defaultShouldRevalidate
		const sameList =
			listPathOf(currentUrl.pathname) === listPathOf(nextUrl.pathname) &&
			listQuery(currentUrl, carry) === listQuery(nextUrl, carry)
		return sameList ? false : defaultShouldRevalidate
	}
}

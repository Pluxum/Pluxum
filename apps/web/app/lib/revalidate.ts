import type { ShouldRevalidateFunctionArgs } from 'react-router'

// Extension actions update their own slot data; they never change the category list.
function isExtensionAction(formAction: string | undefined): boolean {
	return formAction?.startsWith('/ext/') === true
}

function isExplicitRevalidate({
	formMethod,
	currentUrl,
	nextUrl,
}: Pick<ShouldRevalidateFunctionArgs, 'formMethod' | 'currentUrl' | 'nextUrl'>): boolean {
	return (
		!formMethod &&
		currentUrl.pathname === nextUrl.pathname &&
		currentUrl.search === nextUrl.search &&
		currentUrl.hash === nextUrl.hash
	)
}

/**
 * Query parameters that only say which panel of a page is open or how its list is filtered, by page.
 * They select among data the page already has, so a change of them alone loads nothing and keeps the
 * page's scroll.
 */
const PANEL_PARAMS: Readonly<Record<string, readonly string[]>> = {
	'/admin/plugins': ['plugin', 'q', 'status', 'configurable'],
}

/** The page's path and query without what only selects a panel of it. */
export function pageKeyOf(pathname: string, search: string): string {
	const panels =
		PANEL_PARAMS[pathname] ?? (pathname.startsWith('/market/p/') ? ['q', 'page'] : undefined)
	if (panels === undefined) return `${pathname}${search}`
	const params = new URLSearchParams(search)
	for (const name of panels) params.delete(name)
	const query = params.toString()
	return query === '' ? pathname : `${pathname}?${query}`
}

/** Whether a navigation only opens, switches or closes a panel of the page it is on. */
export function onlyPanelChanged({
	currentUrl,
	nextUrl,
	formMethod,
}: Pick<ShouldRevalidateFunctionArgs, 'formMethod' | 'currentUrl' | 'nextUrl'>): boolean {
	if (formMethod !== undefined && formMethod !== 'GET') return false
	return (
		currentUrl.pathname === nextUrl.pathname &&
		currentUrl.search !== nextUrl.search &&
		pageKeyOf(currentUrl.pathname, currentUrl.search) ===
			pageKeyOf(nextUrl.pathname, nextUrl.search)
	)
}

/**
 * Stage layout `shouldRevalidate`: the category list stays mounted across stage transitions and
 * only reloads after forum write actions (POST/PATCH/DELETE) or explicit `revalidate()`.
 */
export function stageShouldRevalidate(args: ShouldRevalidateFunctionArgs): boolean {
	const { formAction, formMethod, defaultShouldRevalidate } = args
	if (isExtensionAction(formAction)) return false
	if (isExplicitRevalidate(args)) return defaultShouldRevalidate
	if (!formMethod || formMethod === 'GET') return false
	return defaultShouldRevalidate
}

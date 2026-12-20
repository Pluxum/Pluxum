/** Query parameter of the list's own page while a detail is open; `?page=` belongs to the detail. */
export const LIST_PAGE_PARAM = 'cpage'

/**
 * Whether a core pathname is a detail inside a list (`…/t/:id` or `…/new`, e.g. `/c/:slug/new`).
 * Plugin routes may define standalone pages ending in `/new` and should check their matched
 * `list`/`detail` route instead of calling this helper.
 */
export function isDetailPath(pathname: string): boolean {
	return /\/(?:t\/[^/]+|new)\/?$/.test(pathname)
}

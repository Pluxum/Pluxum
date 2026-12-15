/** Query parameter of the list's own page while a detail is open; `?page=` belongs to the detail. */
export const LIST_PAGE_PARAM = 'cpage'

/** Whether a pathname is a detail inside a list (`…/t/:id` or `…/new`). */
export function isDetailPath(pathname: string): boolean {
	return /\/(?:t\/[^/]+|new)\/?$/.test(pathname)
}

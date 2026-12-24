// Which pages' second columns the visitor folded away. Each page has its own answer (folding the
// conversations leaves the administration menu alone), and it lasts: a cookie holds the folded ones,
// like focus reading, so a server-rendered page arrives already folded.

import { useCallback, useSyncExternalStore } from 'react'
import { useLocation, useRouteLoaderData } from 'react-router'

import type { loader as rootLoader } from '../root'
import { formatPreferenceCookie, readCookie } from './cookies'

const SIDE_FOLD_COOKIE = 'forum_side_folded'
/** More pages than have a column; a cookie that only ever grows would weigh on every request. */
const MAX_FOLDED = 24

/** The folded columns as the request's cookie lists them. */
export function sideFoldFromRequest(request: Request): string {
	return readCookie(request.headers.get('cookie'), SIDE_FOLD_COOKIE) ?? ''
}

/**
 * The name a page's column is remembered by: its section of the site (`/messages/:id` is `messages`),
 * and for the further column of a nested page the page too (`/admin/plugins` is `admin-plugins`).
 */
export function sideFoldKey(pathname: string, nested = false): string {
	return pathname
		.split('/')
		.filter((segment) => segment !== '')
		.slice(0, nested ? 2 : 1)
		.join('-')
		.replaceAll(/[^\w-]/g, '')
}

export function isSideFolded(folded: string, key: string): boolean {
	return folded.split('.').includes(key)
}

/** The list with one column switched over. */
export function withSideToggled(folded: string, key: string): string {
	const others = folded.split('.').filter((name) => name !== '' && name !== key)
	return (isSideFolded(folded, key) ? others : [...others, key]).slice(-MAX_FOLDED).join('.')
}

const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
	listeners.add(listener)
	return () => listeners.delete(listener)
}

const current = () => readCookie(document.cookie, SIDE_FOLD_COOKIE) ?? ''

/** Whether this page's column is folded, and the way to switch it. */
export function useSideFold(nested = false): readonly [folded: boolean, toggle: () => void] {
	const key = sideFoldKey(useLocation().pathname, nested)
	const fromServer = useRouteLoaderData<typeof rootLoader>('root')?.sideFolded ?? ''
	const folded = useSyncExternalStore(subscribe, current, () => fromServer)
	const toggle = useCallback(() => {
		// oxlint-disable-next-line unicorn/no-document-cookie -- the fold cookie is meant to be readable and writable here.
		document.cookie = formatPreferenceCookie(SIDE_FOLD_COOKIE, withSideToggled(current(), key))
		for (const listener of listeners) listener()
	}, [key])
	return [isSideFolded(folded, key), toggle]
}

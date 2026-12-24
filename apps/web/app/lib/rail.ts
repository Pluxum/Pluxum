// The category column (rail) on wide screens: the visitor can fold it down to its icons. The
// choice is kept in a cookie, like the theme, so a server-rendered page comes out at the right
// width with no jump after hydration.

import { formatPreferenceCookie, readCookie } from './cookies'

/** `full`: icons and labels. `mini`: icons only, at every wide width. */
export type RailPreference = 'full' | 'mini'

/**
 * How the rail lays out right now:
 *   full          icons and labels
 *   mini          icons only (the visitor folded it)
 *   auto          icons only on laptops (lg up to xl), labels beyond: a detail is open beside a list
 *   auto-sidebar  icons only below 1760px when a 4th column (thread sidebar, a nested page's list) is active
 */
export type RailMode = 'full' | 'mini' | 'auto' | 'auto-sidebar'

export const RAIL_COOKIE = 'forum_rail'

export function railFromRequest(request: Request): RailPreference {
	return readCookie(request.headers.get('cookie'), RAIL_COOKIE) === 'mini' ? 'mini' : 'full'
}

export function railCookie(preference: RailPreference): string {
	return formatPreferenceCookie(RAIL_COOKIE, preference)
}

/** The rail's layout for the visitor's choice, stage depth, and active thread sidebar. */
export function railMode(
	preference: RailPreference,
	depth: number,
	hasThreadSidebar = false,
): RailMode {
	if (preference === 'mini') return 'mini'
	if (depth === 2 && hasThreadSidebar) return 'auto-sidebar'
	return depth === 2 ? 'auto' : 'full'
}

/** The rail's width for a mode. Every change of it animates (see the rail's `transition`). */
export function railWidthClass(mode: RailMode): string {
	if (mode === 'mini') return 'lg:w-16'
	if (mode === 'auto-sidebar') return 'lg:w-16 min-[110rem]:w-[300px]'
	if (mode === 'auto') return 'lg:w-16 xl:w-[276px] 2xl:w-[300px]'
	return 'lg:w-[244px] xl:w-[276px] 2xl:w-[300px]'
}

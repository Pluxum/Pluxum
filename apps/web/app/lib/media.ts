import { useCallback } from 'react'

import { useBrowserValue } from './hydration'

/** Below the `lg` breakpoint: phones and tablets, where the frame has no category column. */
export const NARROW_QUERY = '(max-width: 1023px)'

/** Where `data-rail="auto"` shows only icons (`lg` up to `xl`). Matches `@custom-variant rail-mini`. */
export const RAIL_AUTO_MINI_QUERY = '(min-width: 64rem) and (width < 80rem)'

/** Where `data-rail="auto-sidebar"` collapses to 64px so 4-column thread layouts stay readable. */
export const RAIL_AUTO_SIDEBAR_MINI_QUERY = '(min-width: 64rem) and (width < 110rem)'

/**
 * Whether a media query matches, kept current as the window changes. The server and the page until it
 * has hydrated answer `false`, so markup that depends on it should be something opened later
 * (a menu, a sheet), never what the page first shows.
 */
export function useMediaQuery(query: string): boolean {
	const subscribe = useCallback(
		(onChange: () => void) => {
			const list = window.matchMedia(query)
			list.addEventListener('change', onChange)
			return () => list.removeEventListener('change', onChange)
		},
		[query],
	)
	return useBrowserValue(subscribe, () => window.matchMedia(query).matches, false)
}

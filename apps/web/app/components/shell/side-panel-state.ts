import { useSyncExternalStore } from 'react'

/*
 * The side panel: a page's compact form (`WebPluginPageSpec.panel`), open as the second column
 * beside whatever is on screen. It belongs to the tab: its entries can be opened one after another,
 * going to another page closes it (`useSidePanelLifetime`), and a reload starts without it.
 */
let openPath: string | null = null
const listeners = new Set<() => void>()
let stopViewportWatch: (() => void) | null = null

function subscribe(listener: () => void) {
	listeners.add(listener)
	return () => listeners.delete(listener)
}

function onViewportChange(event: MediaQueryListEvent): void {
	if (!event.matches) openSidePanel(null)
}

function syncViewportWatch(): void {
	if (openPath === null) {
		stopViewportWatch?.()
		stopViewportWatch = null
		return
	}
	if (stopViewportWatch !== null || typeof window === 'undefined') return
	const media = window.matchMedia('(min-width: 1024px)')
	media.addEventListener('change', onViewportChange)
	stopViewportWatch = () => media.removeEventListener('change', onViewportChange)
}

/** Only wide screens have the room; phones go to the page instead. */
export function sidePanelFits(): boolean {
	return window.matchMedia('(min-width: 1024px)').matches
}

/** Opens the panel of the page at `path`; null closes it. */
export function openSidePanel(path: string | null): void {
	const next = path !== null && sidePanelFits() ? path : null
	if (next === openPath) return
	openPath = next
	syncViewportWatch()
	for (const listener of listeners) listener()
}

/** The path whose panel was asked for, or null. */
export function useSidePanelPath(): string | null {
	return useSyncExternalStore(
		subscribe,
		() => openPath,
		() => null,
	)
}

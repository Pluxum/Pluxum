export type ScrollIntoViewOptions = Readonly<{
	block?: ScrollLogicalPosition
	inline?: ScrollLogicalPosition
	behavior?: 'smooth' | 'auto'
}>

type ScrollHandler = (element: HTMLElement, options?: ScrollIntoViewOptions) => boolean

let registeredHandler: ScrollHandler | null = null

/**
 * Lets the host app plug in its smooth-scroll controller (Lenis) so plugins can scroll inside
 * desktop panes without importing host internals or fighting wheel inertia.
 */
export function registerScrollHandler(handler: ScrollHandler | null): void {
	registeredHandler = handler
}

/** How long a closing sheet or dialog may keep the page locked before it is scrolled regardless. */
const UNLOCK_WAIT_MS = 600

function pageLocked(): boolean {
	return (
		document.documentElement.style.overflow === 'hidden' ||
		document.body.style.overflow === 'hidden'
	)
}

/**
 * Runs `scroll` once the page can scroll again. An open sheet or dialog locks it, and keeps it
 * locked while it slides away, so a scroll asked for as it closes would do nothing.
 */
export function whenPageUnlocks(scroll: () => void): void {
	const deadline = performance.now() + UNLOCK_WAIT_MS
	const check = () => {
		if (pageLocked() && performance.now() < deadline) requestAnimationFrame(check)
		else scroll()
	}
	check()
}

/**
 * Scrolls `element` into view via the host's smooth-scroll controller when active, falling back
 * to native `scrollIntoView` (respecting `prefers-reduced-motion`).
 */
export function scrollIntoViewSmart(element: HTMLElement, options?: ScrollIntoViewOptions): void {
	if (registeredHandler !== null && registeredHandler(element, options)) return
	const reduced =
		typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
	const behavior: ScrollBehavior = options?.behavior === 'smooth' && !reduced ? 'smooth' : 'auto'
	element.scrollIntoView({
		block: options?.block ?? 'nearest',
		inline: options?.inline ?? 'nearest',
		behavior,
	})
}

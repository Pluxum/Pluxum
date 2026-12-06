import Lenis from 'lenis'
import { type RefObject, useEffect } from 'react'

/*
 * Smooth wheel scrolling (Lenis) for mouse and trackpad. Touch keeps the platform's own scrolling,
 * and so does anyone who asks the system for reduced motion.
 *
 * Wide screens scroll each pane on its own, so every pane gets its own instance (`useSmoothScroll`),
 * and the window gets one for the pages and widths where the document itself scrolls
 * (`WindowSmoothScroll`). A pane at its top or bottom hands the wheel on to the window, which then
 * does nothing when the document can't scroll.
 */

const instances = new Map<HTMLElement | Window, Lenis>()
const MAX_SCROLL_CACHE = 60
const paneScrollCache = new Map<string, number>()

export function rememberPaneScroll(key: string, scrollTop: number): void {
	if (paneScrollCache.has(key)) paneScrollCache.delete(key)
	paneScrollCache.set(key, scrollTop)
	if (paneScrollCache.size > MAX_SCROLL_CACHE) {
		const oldest = paneScrollCache.keys().next().value
		if (oldest !== undefined) paneScrollCache.delete(oldest)
	}
}

export function readPaneScroll(key: string): number | undefined {
	return paneScrollCache.get(key)
}

export function useRememberPaneScroll(
	ref: RefObject<HTMLElement | null>,
	key: string | null,
): void {
	useEffect(() => {
		const element = ref.current
		if (element === null || key === null) return undefined
		const record = () => rememberPaneScroll(key, element.scrollTop)
		element.addEventListener('scroll', record, { passive: true })
		return () => {
			record()
			element.removeEventListener('scroll', record)
		}
	}, [ref, key])
}

function wanted(): boolean {
	return window.matchMedia('(pointer: fine) and (prefers-reduced-motion: no-preference)').matches
}

/**
 * A modal (palette, dialog, sheet) locks the page's scroll with `overflow: hidden`; a script can
 * still scroll it, so Lenis stands aside while one is open and the wheel stays with the modal.
 */
function pageLocked(): boolean {
	return (
		document.documentElement.style.overflow === 'hidden' ||
		document.body.style.overflow === 'hidden'
	)
}

const NESTED_SCROLL_GUARD =
	'[data-lenis-prevent], [role="dialog"], [role="listbox"], [role="menu"], [data-slot="popover"], textarea, pre, [contenteditable="true"]'

function shouldYieldWheel(event: Event, wrapper: HTMLElement | Window): boolean {
	if (pageLocked()) return true
	const rawTarget = event.target
	let el: Element | null =
		rawTarget instanceof Element
			? rawTarget
			: rawTarget instanceof Node
				? rawTarget.parentElement
				: null
	const boundary = wrapper instanceof Window ? document.documentElement : wrapper
	while (el !== null && el !== boundary) {
		if (el.matches(NESTED_SCROLL_GUARD)) return true
		if (el instanceof HTMLElement && event instanceof WheelEvent) {
			const style = window.getComputedStyle(el)
			if (
				/(auto|scroll|overlay)/.test(style.overflowY) &&
				el.scrollHeight > el.clientHeight + 1 &&
				event.deltaY !== 0
			) {
				if (
					(event.deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) ||
					(event.deltaY < 0 && el.scrollTop > 1)
				) {
					return true
				}
			}
			if (
				/(auto|scroll|overlay)/.test(style.overflowX) &&
				el.scrollWidth > el.clientWidth + 1 &&
				event.deltaX !== 0
			) {
				if (
					(event.deltaX > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) ||
					(event.deltaX < 0 && el.scrollLeft > 1)
				) {
					return true
				}
			}
		}
		el = el.parentElement
	}
	return false
}

function create(wrapper: HTMLElement | Window): Lenis {
	const element = wrapper instanceof Window ? undefined : wrapper
	return new Lenis({
		wrapper,
		...(element === undefined ? {} : { content: element, eventsTarget: element }),
		autoRaf: true,
		// How much of the remaining distance each frame covers: higher settles sooner.
		lerp: 0.16,
		// Lists, menus, code blocks and the editor scroll on their own, natively.
		allowNestedScroll: true,
		// Panes change content without changing size (a new thread, more replies): read the
		// scrollable height live rather than from a resize observer.
		naiveDimensions: true,
		// A click on a link to another page stops a glide still under way, so it can't fight the
		// scroll reset of the page it opens.
		stopInertiaOnNavigate: true,
		virtualScroll: ({ event }) => !shouldYieldWheel(event, wrapper),
	})
}

/** Smooth wheel scrolling inside a scrolling pane, while `enabled`. */
export function useSmoothScroll(ref: RefObject<HTMLElement | null>, enabled = true) {
	useEffect(() => {
		const element = ref.current
		if (!enabled || element === null || !wanted()) return undefined
		const lenis = create(element)
		instances.set(element, lenis)
		return () => {
			instances.delete(element)
			lenis.destroy()
		}
	}, [ref, enabled])
}

/** Smooth wheel scrolling of the document. Draws nothing. */
export function WindowSmoothScroll() {
	useEffect(() => {
		if (!wanted()) return undefined
		const lenis = create(window)
		instances.set(window, lenis)
		return () => {
			instances.delete(window)
			lenis.destroy()
		}
	}, [])
	return null
}

/**
 * Jumps a pane to `top` at once, stopping any glide first: a native `scrollTo` alone would be
 * undone by a glide still under way.
 */
export function jumpPaneTo(element: HTMLElement, top: number) {
	const lenis = instances.get(element)
	if (lenis === undefined) {
		element.scrollTo({ top })
		return
	}
	lenis.scrollTo(top, { immediate: true, force: true })
}

/**
 * Scrolls `element` into view inside its smooth-scrolling pane (accounting for any sticky pane
 * header), or falls back to native `scrollIntoView` when Lenis is inactive.
 */
export function scrollElementIntoView(element: HTMLElement) {
	let cursor: HTMLElement | null = element.parentElement
	while (cursor !== null) {
		const lenis = instances.get(cursor)
		if (lenis !== undefined) {
			const paneRect = cursor.getBoundingClientRect()
			const elRect = element.getBoundingClientRect()
			const headHeight = cursor.querySelector<HTMLElement>('.lg\\:pane-bar')?.offsetHeight ?? 0
			const visibleTop = paneRect.top + headHeight + 8
			const visibleBottom = paneRect.bottom - 8
			if (elRect.top < visibleTop) {
				lenis.scrollTo(Math.max(0, cursor.scrollTop + (elRect.top - visibleTop)), {
					duration: 0.25,
				})
			} else if (elRect.bottom > visibleBottom) {
				lenis.scrollTo(cursor.scrollTop + (elRect.bottom - visibleBottom), { duration: 0.25 })
			}
			return
		}
		cursor = cursor.parentElement
	}
	element.scrollIntoView({ block: 'nearest' })
}

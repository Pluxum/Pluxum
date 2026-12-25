import Lenis from 'lenis'
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'
import { NavigationType, useNavigationType } from 'react-router'
import { registerScrollHandler, type ScrollIntoViewOptions } from '@pluxum/ui'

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

function rememberPaneScroll(key: string, scrollTop: number): void {
	paneScrollCache.delete(key)
	paneScrollCache.set(key, scrollTop)
	if (paneScrollCache.size > MAX_SCROLL_CACHE) {
		const oldest = paneScrollCache.keys().next().value
		if (oldest !== undefined) paneScrollCache.delete(oldest)
	}
}

/**
 * Puts a pane where it was. Floors off screen are not laid out (`post-card-cv`) and stand in with a
 * guessed height, so a remembered distance would land elsewhere: they are all laid out for the
 * moment it takes, after which each keeps its real height.
 */
function restorePane(pane: HTMLElement, top: number): void {
	pane.dataset.restoring = ''
	jumpPaneTo(pane, top)
	requestAnimationFrame(() => requestAnimationFrame(() => delete pane.dataset.restoring))
}

/**
 * The scroll position of a pane that shows one thing after another, `key` naming the one it shows.
 * Browser back and forward return to where that one was left; any other arrival goes to `place`
 * (the top, unless given).
 *
 * The position is recorded while the pane scrolls and never read when it changes: by then the pane
 * already shows the next thing, or is gone. Layout effects, so the listener is off before the pane
 * is moved for that next thing.
 */
export function usePaneScroll(
	ref: RefObject<HTMLElement | null>,
	key: string | null,
	place: (pane: HTMLElement, from: string) => void = (pane) => jumpPaneTo(pane, 0),
): void {
	const navType = useNavigationType()
	const shown = useRef<string | null>(null)
	useLayoutEffect(() => {
		const from = shown.current
		if (from === key) return
		shown.current = key
		const pane = ref.current
		if (key === null || pane === null) return
		const left = navType === NavigationType.Pop ? paneScrollCache.get(key) : undefined
		if (left !== undefined) restorePane(pane, left)
		// A pane that just appeared is at its top, or where the reader scrolled before hydration.
		else if (from !== null) place(pane, from)
		rememberPaneScroll(key, pane.scrollTop)
		// oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-effect-dependencies -- `place` belongs to the arrival at `key`.
	}, [ref, key, navType])
	useLayoutEffect(() => {
		const pane = ref.current
		if (key === null || pane === null) return undefined
		const record = () => rememberPaneScroll(key, pane.scrollTop)
		pane.addEventListener('scroll', record, { passive: true })
		return () => pane.removeEventListener('scroll', record)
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
	if (
		wrapper instanceof Window &&
		document.documentElement.scrollHeight <= window.innerHeight + 1 &&
		document.documentElement.scrollWidth <= window.innerWidth + 1
	) {
		return true
	}
	const rawTarget = event.target
	let el: Element | null =
		rawTarget instanceof Element
			? rawTarget
			: rawTarget instanceof Node
				? rawTarget.parentElement
				: null
	const boundary = wrapper instanceof Window ? document.documentElement : wrapper
	const deltaY = event instanceof WheelEvent ? event.deltaY : 0
	const deltaX = event instanceof WheelEvent ? event.deltaX : 0
	while (el !== null && el !== boundary) {
		if (el.matches(NESTED_SCROLL_GUARD)) return true
		if (el instanceof HTMLElement && (deltaY !== 0 || deltaX !== 0)) {
			const canScrollY = deltaY !== 0 && el.scrollHeight > el.clientHeight + 1
			const canScrollX = deltaX !== 0 && el.scrollWidth > el.clientWidth + 1
			// Skip getComputedStyle for elements that cannot overflow along the wheel axis.
			if (canScrollY || canScrollX) {
				const style = window.getComputedStyle(el)
				if (canScrollY && /(auto|scroll|overlay)/.test(style.overflowY)) {
					if (
						(deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) ||
						(deltaY < 0 && el.scrollTop > 1)
					) {
						return true
					}
				}
				if (canScrollX && /(auto|scroll|overlay)/.test(style.overflowX)) {
					if (
						(deltaX > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) ||
						(deltaX < 0 && el.scrollLeft > 1)
					) {
						return true
					}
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
		registerScrollHandler(scrollWithLenis)
		const lenis = wanted() ? create(window) : undefined
		if (lenis !== undefined) instances.set(window, lenis)
		return () => {
			registerScrollHandler(null)
			if (lenis !== undefined) {
				instances.delete(window)
				lenis.destroy()
			}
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
 * A column that just appeared beside what one of its rows opened: brings that row into view, unless
 * the column was put back where it had been left.
 */
export function useRevealCurrent(
	ref: RefObject<HTMLElement | null>,
	shown: boolean,
	selector = '[aria-current="page"]',
): void {
	useLayoutEffect(() => {
		const pane = ref.current
		if (!shown || pane === null || pane.scrollTop > 0) return
		const row = pane.querySelector(selector)?.getBoundingClientRect()
		const view = pane.getBoundingClientRect()
		if (row === undefined || row.bottom <= view.bottom) return
		jumpPaneTo(pane, row.top - view.top - (view.height - row.height) / 2)
	}, [ref, shown, selector])
}

function targetScrollTopFor(
	containerTop: number,
	containerHeight: number,
	containerScrollTop: number,
	elementRect: DOMRect,
	headHeight: number,
	block: ScrollLogicalPosition,
): number | null {
	const visibleTop = containerTop + headHeight + 8
	const visibleBottom = containerTop + containerHeight - 8
	if (block === 'start') {
		return Math.max(0, containerScrollTop + (elementRect.top - visibleTop))
	}
	if (block === 'end') {
		return Math.max(0, containerScrollTop + (elementRect.bottom - visibleBottom))
	}
	if (block === 'center') {
		const center = visibleTop + (visibleBottom - visibleTop) / 2
		return Math.max(0, containerScrollTop + (elementRect.top + elementRect.height / 2 - center))
	}
	if (elementRect.top < visibleTop) {
		return Math.max(0, containerScrollTop + (elementRect.top - visibleTop))
	}
	if (elementRect.bottom > visibleBottom) {
		return Math.max(0, containerScrollTop + (elementRect.bottom - visibleBottom))
	}
	return null
}

function scrollWithLenis(element: HTMLElement, options?: ScrollIntoViewOptions): boolean {
	const block = options?.block ?? 'nearest'
	const immediate =
		options?.behavior === 'auto' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
	const scrollOpts = immediate ? { immediate: true, force: true } : { duration: 0.28, force: true }

	let cursor: HTMLElement | null = element.parentElement
	while (cursor !== null) {
		const lenis = instances.get(cursor)
		if (lenis !== undefined) {
			const paneRect = cursor.getBoundingClientRect()
			const elRect = element.getBoundingClientRect()
			const headHeight =
				cursor.querySelector<HTMLElement>('.lg\\:pane-bar, .lg\\:pane-head')?.offsetHeight ?? 0
			const nextTop = targetScrollTopFor(
				paneRect.top,
				paneRect.height,
				cursor.scrollTop,
				elRect,
				headHeight,
				block,
			)
			if (nextTop !== null) lenis.scrollTo(nextTop, scrollOpts)
			return true
		}
		cursor = cursor.parentElement
	}

	const windowLenis = instances.get(window)
	if (windowLenis !== undefined && document.documentElement.scrollHeight > window.innerHeight + 1) {
		const elRect = element.getBoundingClientRect()
		const headerHeight = document.querySelector<HTMLElement>('header')?.offsetHeight ?? 0
		const nextTop = targetScrollTopFor(
			0,
			window.innerHeight,
			window.scrollY,
			elRect,
			headerHeight,
			block,
		)
		if (nextTop !== null) windowLenis.scrollTo(nextTop, scrollOpts)
		return true
	}
	return false
}

/**
 * Scrolls `element` into view inside its smooth-scrolling pane (accounting for any sticky pane
 * header), or falls back to native `scrollIntoView` when Lenis is inactive.
 */
export function scrollElementIntoView(element: HTMLElement, options?: ScrollIntoViewOptions) {
	if (scrollWithLenis(element, options)) return
	element.scrollIntoView({
		block: options?.block ?? 'nearest',
		inline: options?.inline ?? 'nearest',
		behavior: options?.behavior ?? 'auto',
	})
}

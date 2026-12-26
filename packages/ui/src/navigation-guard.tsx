import { useEffect, useRef } from 'react'
import { type BlockerFunction, NavigationType, useBlocker } from 'react-router'

/** https://html.spec.whatwg.org/#closewatcher; not in TypeScript's DOM library yet. */
declare const CloseWatcher: new () => EventTarget & Readonly<{ destroy: () => void }>

type Attempt = Parameters<BlockerFunction>[0]

/** What a guard does with a navigation it held back: exactly one of these settles it. */
export type HeldNavigation = Readonly<{ proceed: () => void; cancel: () => void }>

type Guard = Readonly<{
	blocks: (attempt: Attempt) => boolean
	onHeld: (held: HeldNavigation) => void
}>

/*
 * React Router asks a single blocker per page: with several `useBlocker` calls mounted only the last
 * one counts. So the page has one (`NavigationGuards`, mounted by the host) and everything that wants
 * to hold a navigation registers here; the guard registered last is asked first.
 */
const guards: Array<{ current: Guard }> = []

/** Holds navigations that `guard.blocks` while `active`. Needs `NavigationGuards` on the page. */
export function useNavigationGuard(active: boolean, guard: Guard): void {
	const latest = useRef(guard)
	useEffect(() => {
		latest.current = guard
	})
	useEffect(() => {
		if (!active) return undefined
		guards.push(latest)
		return () => {
			const index = guards.lastIndexOf(latest)
			if (index >= 0) guards.splice(index, 1)
		}
	}, [active])
}

/**
 * The browser's back button (or gesture) closes an open sheet instead of leaving the page under it.
 * Following a link inside the sheet is not held.
 *
 * A guard only sees navigations inside the site. When this page is where the visit began, going back
 * leaves the document; `CloseWatcher`, where the browser has it, receives the phone's back button
 * before that happens.
 */
export function useBackToClose(isOpen: boolean, close: () => void): void {
	const latest = useRef(close)
	useEffect(() => {
		latest.current = close
	})
	useNavigationGuard(isOpen, {
		blocks: ({ historyAction }) => historyAction === NavigationType.Pop,
		onHeld: ({ cancel }) => {
			cancel()
			close()
		},
	})
	useEffect(() => {
		if (!isOpen || typeof CloseWatcher !== 'function') return undefined
		let watcher: InstanceType<typeof CloseWatcher>
		try {
			watcher = new CloseWatcher()
		} catch {
			return undefined
		}
		watcher.addEventListener('close', () => latest.current())
		return () => watcher.destroy()
	}, [isOpen])
}

/** The page's one blocker. The host mounts it once, inside the router. Draws nothing. */
export function NavigationGuards(): null {
	const holder = useRef<{ current: Guard } | null>(null)
	const blocker = useBlocker((attempt) => {
		holder.current = guards.findLast((guard) => guard.current.blocks(attempt)) ?? null
		return holder.current !== null
	})
	const settled = useRef(false)
	useEffect(() => {
		if (blocker.state !== 'blocked') return
		settled.current = false
		const once = (settle: () => void) => () => {
			if (settled.current) return
			settled.current = true
			settle()
		}
		const held = { proceed: once(blocker.proceed), cancel: once(blocker.reset) }
		if (holder.current === null) held.cancel()
		else holder.current.current.onHeld(held)
	}, [blocker])
	return null
}

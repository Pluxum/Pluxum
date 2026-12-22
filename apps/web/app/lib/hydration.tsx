import { Suspense, useEffect, useSyncExternalStore, type ReactNode } from 'react'

/*
 * Every plugin slot is a Suspense boundary, so a long thread arrives as several hundred of them. Left
 * alone React wakes them all in one pass once the page is idle. A change above them that comes sooner
 * makes it wake them one by one, starting the page over after each: seconds of a frozen page. So a
 * value the server could only guess (the time zone, the width of the window) keeps the server's answer
 * until everything on the page is awake.
 */

let awake = false
let expected = false
/** Whether the page is still a server-rendered one that has not fully woken. */
const waking = () => expected && !awake
const listeners = new Set<() => void>()

function subscribeAwake(listener: () => void): () => void {
	listeners.add(listener)
	return () => listeners.delete(listener)
}

/** Boundaries inside boundaries wake a pass later than those around them; the mark waits for both. */
const DEPTH = 3

function Mark() {
	useEffect(() => {
		if (awake) return
		awake = true
		for (const listener of listeners) listener()
	}, [])
	return null
}

/** Draws nothing; tells `useBrowserValue` that the page around it has hydrated. Mounted once, last. */
export function HydrationMark() {
	let mark: ReactNode = <Mark />
	for (let depth = 0; depth < DEPTH; depth++) mark = <Suspense fallback={null}>{mark}</Suspense>
	return mark
}

/** The browser entry is about to hydrate a server-rendered page, which ends with `HydrationMark`. */
export function expectHydration(): void {
	expected = true
}

/**
 * Settles once the page has hydrated; at once where nothing is being hydrated. Data that reaches a
 * boundary before it wakes would make its first render differ from what the server sent.
 */
export function whenHydrated(): Promise<void> {
	if (!waking()) return Promise.resolve()
	return new Promise((resolve) => {
		const stop = subscribeAwake(() => {
			stop()
			resolve()
		})
	})
}

/**
 * A value only the browser knows, kept current through `subscribe`. The server's render, and the page
 * until it has fully hydrated, show `server`; pages opened after that show the real one at once.
 */
export function useBrowserValue<T>(
	subscribe: (onChange: () => void) => () => void,
	read: () => T,
	server: T,
): T {
	return useSyncExternalStore(
		(onChange) => {
			const stopAwake = subscribeAwake(onChange)
			const stop = subscribe(onChange)
			return () => {
				stopAwake()
				stop()
			}
		},
		() => (waking() ? server : read()),
		() => server,
	)
}

const never = () => () => undefined

/** Whether the page has fully hydrated. Already true for whatever a later navigation opens. */
export function useHydrated(): boolean {
	return useBrowserValue(never, () => true, false)
}

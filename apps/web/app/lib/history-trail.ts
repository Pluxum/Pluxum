/*
 * What this tab's history holds before the current entry, as far as this page load has seen it. The
 * browser tells a page nothing about its neighbours, but "back to the list" on a phone needs to know
 * whether the list is still there, a step or more behind, with its scroll and its filters.
 *
 * React Router numbers its entries (`history.state.idx`), which is all the place this needs.
 */

export type TrailEntry = Readonly<{ pathname: string; search: string; depth: 0 | 1 | 2 }>

export type Trail = Map<number, TrailEntry>

const trail: Trail = new Map()

function currentIndex(): number | null {
	const state: unknown = window.history.state
	if (typeof state !== 'object' || state === null || !('idx' in state)) return null
	return typeof state.idx === 'number' ? state.idx : null
}

/** Notes the entry now on screen. A push drops whatever lay ahead of it. */
export function recordTrail(
	{ pathname, search }: Readonly<{ pathname: string; search: string }>,
	depth: TrailEntry['depth'],
	pushed: boolean,
): void {
	const index = currentIndex()
	if (index === null) return
	trail.set(index, { pathname, search, depth })
	if (!pushed) return
	for (const other of trail.keys()) if (other > index) trail.delete(other)
}

/**
 * How far back the nearest entry shallower than `depth` lies (`-1`, `-2`, …), so that a thread read
 * page by page, or left for another thread, is still one step from where it was opened. Null when
 * that entry is not `accept`ed, or this page load has not seen it.
 */
export function stepsOut(
	entries: ReadonlyMap<number, TrailEntry>,
	from: number,
	depth: 1 | 2,
	accept: (entry: TrailEntry) => boolean = () => true,
): number | null {
	for (let index = from - 1; index >= 0; index--) {
		const entry = entries.get(index)
		if (entry === undefined) return null
		if (entry.depth < depth) return accept(entry) ? index - from : null
	}
	return null
}

/** `stepsOut` from the entry now on screen. */
export function stepsOutOfHere(
	depth: 1 | 2,
	accept?: (entry: TrailEntry) => boolean,
): number | null {
	const index = currentIndex()
	return index === null ? null : stepsOut(trail, index, depth, accept)
}

/** A click that follows the link here, rather than opening it in another tab or window. */
export function isPlainClick(
	event: Readonly<{
		button: number
		metaKey: boolean
		ctrlKey: boolean
		shiftKey: boolean
		altKey: boolean
	}>,
): boolean {
	return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

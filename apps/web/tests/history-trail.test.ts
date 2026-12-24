import { afterEach, describe, expect, it } from 'vitest'

import { recordTrail, stepsOut, stepsOutOfHere, type TrailEntry } from '../app/lib/history-trail'

const home: TrailEntry = { pathname: '/', search: '', depth: 0 }
const list: TrailEntry = { pathname: '/c/general', search: '', depth: 1 }
const thread: TrailEntry = { pathname: '/c/general/t/1', search: '', depth: 2 }

const wantsList = (entry: TrailEntry) => entry.depth === 1

const trailOf = (...entries: TrailEntry[]) => new Map(entries.map((entry, i) => [i, entry]))

function visit(idx: number, entry: TrailEntry, pushed: boolean) {
	window.history.replaceState({ idx }, '')
	recordTrail(entry, entry.depth, pushed)
}

describe('stepsOut', () => {
	it('goes back to where a thread was opened from', () => {
		expect(stepsOut(trailOf(list, thread), 1, 2)).toBe(-1)
		expect(stepsOut(trailOf(home, thread), 1, 2)).toBe(-1)
	})

	it('steps over the pages and threads read since', () => {
		expect(stepsOut(trailOf(home, thread, thread, thread), 3, 2)).toBe(-3)
	})

	it('has no answer when the visit began here, or the way back was not seen', () => {
		expect(stepsOut(trailOf(thread), 0, 2)).toBeNull()
		expect(stepsOut(new Map([[4, thread]]), 4, 2)).toBeNull()
	})

	it('stops at the first shallower entry, wanted or not', () => {
		expect(stepsOut(trailOf(list, home, thread), 2, 2, wantsList)).toBeNull()
	})
})

describe('recordTrail', () => {
	afterEach(() => window.history.replaceState(null, ''))

	it('forgets what a push replaced', () => {
		visit(0, home, false)
		visit(1, list, true)
		visit(2, thread, true)
		expect(stepsOutOfHere(2)).toBe(-1)
		// Back to the overview, then straight into a thread: the list is gone from the history.
		visit(0, home, false)
		visit(1, thread, true)
		expect(stepsOutOfHere(2)).toBe(-1)
		visit(2, thread, false)
		expect(stepsOutOfHere(2)).toBe(-2)
	})

	it('says nothing without an entry number', () => {
		window.history.replaceState(null, '')
		expect(stepsOutOfHere(2)).toBeNull()
	})
})

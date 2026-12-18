// State changes that run inside a view transition: the stage motion comes back when the browser
// aborts the transition, and the abort is not left as an unhandled rejection.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { guardViewTransitions, withViewTransition } from '../app/lib/view-transition'

describe('withViewTransition', () => {
	const unhandled: unknown[] = []
	const onUnhandled = (reason: unknown) => unhandled.push(reason)

	beforeEach(() => {
		unhandled.length = 0
		process.on('unhandledRejection', onUnhandled)
		vi.stubGlobal('matchMedia', () => ({ matches: false }))
		delete document.documentElement.dataset.stageMotion
	})
	afterEach(() => {
		process.off('unhandledRejection', onUnhandled)
		vi.unstubAllGlobals()
		Reflect.deleteProperty(document, 'startViewTransition')
	})

	it('restores the stage motion and raises nothing when the browser aborts the transition', async () => {
		const aborted = new DOMException(
			'Transition was aborted because of invalid state',
			'InvalidStateError',
		)
		Reflect.set(document, 'startViewTransition', (update: () => void) => {
			update()
			return { finished: Promise.reject(aborted) }
		})
		const update = vi.fn<() => void>()
		withViewTransition(update, 'theme')
		expect(update).toHaveBeenCalledTimes(1)
		expect(document.documentElement.dataset.stageMotion).toBe('theme')
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(document.documentElement.dataset.stageMotion).toBeUndefined()
		expect(unhandled).toEqual([])
	})
})

const abort = () => Promise.reject(new DOMException('Transition was aborted', 'AbortError'))

describe('guardViewTransitions', () => {
	const unhandled: unknown[] = []
	const onUnhandled = (reason: unknown) => unhandled.push(reason)

	beforeEach(() => {
		unhandled.length = 0
		process.on('unhandledRejection', onUnhandled)
	})
	afterEach(() => {
		process.off('unhandledRejection', onUnhandled)
		Reflect.deleteProperty(document, 'startViewTransition')
	})

	it('marks an aborted transition of any caller as handled', async () => {
		const start = vi.fn<(update: () => void) => Record<string, Promise<never>>>((update) => {
			update()
			return { ready: abort(), updateCallbackDone: abort(), finished: abort() }
		})
		Object.defineProperty(document, 'startViewTransition', {
			value: start,
			configurable: true,
			writable: true,
		})
		guardViewTransitions()
		const update = vi.fn<() => void>()
		// The router calls the browser API itself and never awaits these promises.
		const guarded: unknown = Reflect.get(document, 'startViewTransition')
		if (typeof guarded === 'function') Reflect.apply(guarded, document, [update])
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(update).toHaveBeenCalledOnce()
		expect(start).toHaveBeenCalledOnce()
		expect(unhandled).toEqual([])
	})
})

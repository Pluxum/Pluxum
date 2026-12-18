// State changes that run inside a view transition: the stage motion comes back when the browser
// aborts the transition, and the abort is not left as an unhandled rejection.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { withViewTransition } from '../app/lib/view-transition'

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

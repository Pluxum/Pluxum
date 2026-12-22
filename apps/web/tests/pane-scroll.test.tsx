// Where a pane is scrolled when it comes to show something else, and when the visitor goes back.
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { usePaneScroll } from '../app/components/stage/smooth-scroll'

function Pane() {
	const ref = useRef<HTMLDivElement>(null)
	usePaneScroll(ref, useLocation().pathname)
	return <div ref={ref} data-pane />
}

describe('usePaneScroll', () => {
	let container: HTMLDivElement
	let root: Root
	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		root = createRoot(container)
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		container.remove()
	})

	it('starts new things at the top and returns to where the last one was left', async () => {
		const router = createMemoryRouter([{ path: '*', element: <Pane /> }], {
			initialEntries: ['/a'],
		})
		await act(async () => root.render(<RouterProvider router={router} />))
		const pane = container.querySelector<HTMLElement>('[data-pane]')
		if (pane === null) throw new Error('no pane')
		const scrollTo = (top: number) => {
			pane.scrollTop = top
			pane.dispatchEvent(new Event('scroll'))
		}

		scrollTo(600)
		await act(async () => router.navigate('/b'))
		expect(pane.scrollTop).toBe(0)
		scrollTo(250)
		await act(async () => router.navigate(-1))
		expect(pane.scrollTop).toBe(600)
		await act(async () => router.navigate(1))
		expect(pane.scrollTop).toBe(250)
		// Following a link to a page seen before is a new visit.
		await act(async () => router.navigate('/a'))
		expect(pane.scrollTop).toBe(0)
	})
})

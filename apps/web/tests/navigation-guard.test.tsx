// The page's one navigation blocker, shared by unsaved forms and open sheets.
import {
	NavigationGuards,
	useBackToClose,
	useNavigationGuard,
	type HeldNavigation,
} from '@pluxum/ui'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { sameSearch } from '../app/routes/search'

let held: HeldNavigation | null = null

function Sheet() {
	const [open, setOpen] = useState(true)
	useBackToClose(open, () => setOpen(false))
	return <p>{open ? 'open' : 'closed'}</p>
}

function Form() {
	useNavigationGuard(true, {
		blocks: () => true,
		onHeld: (navigation) => {
			held = navigation
		},
	})
	return <p>form</p>
}

describe('navigation guards', () => {
	let container: HTMLDivElement
	let root: Root
	beforeEach(() => {
		held = null
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		root = createRoot(container)
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		container.remove()
	})

	async function open(page: React.ReactNode) {
		const router = createMemoryRouter(
			[
				{
					element: (
						<>
							<NavigationGuards />
							<Outlet />
						</>
					),
					children: [
						{ path: '/', element: <p>home</p> },
						{ path: '/page', element: page },
					],
				},
			],
			{ initialEntries: ['/', '/page'] },
		)
		await act(async () => root.render(<RouterProvider router={router} />))
		return router
	}

	it('closes an open sheet on the way back, then lets go', async () => {
		const router = await open(<Sheet />)
		await act(async () => router.navigate(-1))
		expect(container.textContent).toBe('closed')
		expect(router.state.location.pathname).toBe('/page')
		await act(async () => router.navigate(-1))
		expect(container.textContent).toBe('home')
	})

	it('does not hold a link followed inside the sheet', async () => {
		const router = await open(<Sheet />)
		await act(async () => router.navigate('/'))
		expect(container.textContent).toBe('home')
	})

	it('asks the guard registered last, and one held navigation is settled once', async () => {
		const router = await open(
			<>
				<Form />
				<Sheet />
			</>,
		)
		await act(async () => router.navigate(-1))
		expect(held).toBeNull()
		expect(container.textContent).toBe('formclosed')
		await act(async () => router.navigate(-1))
		expect(held).not.toBeNull()
		await act(async () => held?.cancel())
		await act(async () => held?.proceed())
		expect(router.state.location.pathname).toBe('/page')
		await act(async () => router.navigate(-1))
		await act(async () => held?.proceed())
		expect(router.state.location.pathname).toBe('/')
	})
})

const same = (a: string, b: string) => sameSearch(new URLSearchParams(a), new URLSearchParams(b))

describe('sameSearch', () => {
	it('ignores empty fields and stray spaces', () => {
		expect(same('q=a', 'q=a')).toBe(true)
		expect(same('q=a+&authorId=', 'q=a')).toBe(true)
	})
	it('tells other searches apart', () => {
		expect(same('q=a', 'q=b')).toBe(false)
		expect(same('q=a&authorId=me', 'q=a')).toBe(false)
	})
})

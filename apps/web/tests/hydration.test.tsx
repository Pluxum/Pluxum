// A thread arrives as hundreds of Suspense boundaries, one per plugin slot. These tests hold the rule
// that keeps waking them cheap: nothing above them changes, and no data reaches them, until all have.
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, Suspense } from 'react'
import { hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SLOTS = 40

describe('hydration', () => {
	let container: HTMLDivElement
	let root: Root | undefined
	let hydration: typeof import('../app/lib/hydration')
	let createQueryClient: (typeof import('../app/lib/query'))['createQueryClient']

	beforeEach(async () => {
		// Whether the page has hydrated is remembered for the life of the page: each test is a new one.
		vi.resetModules()
		hydration = await import('../app/lib/hydration')
		;({ createQueryClient } = await import('../app/lib/query'))
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(async () => {
		await act(async () => root?.unmount())
		container.remove()
	})

	it('shows the server its value first, then the real one, without waking slots one by one', async () => {
		let hosts = 0
		const { HydrationMark, useBrowserValue } = hydration
		const Host = () => {
			hosts++
			const width = useBrowserValue(
				() => () => undefined,
				() => 'narrow',
				'wide',
			)
			return (
				<main data-width={width}>
					{Array.from({ length: SLOTS }, (_, i) => (
						<Suspense key={i} fallback={null}>
							<i>{width}</i>
						</Suspense>
					))}
				</main>
			)
		}
		const app = (
			<>
				<Host />
				<HydrationMark />
			</>
		)
		container.innerHTML = renderToString(app)
		expect(container.querySelector('main')?.dataset.width).toBe('wide')
		const errors: unknown[] = []
		hosts = 0
		hydration.expectHydration()
		await act(async () => {
			root = hydrateRoot(container, app, { onRecoverableError: (error) => errors.push(error) })
		})
		expect(errors).toEqual([])
		expect(container.querySelector('main')?.dataset.width).toBe('narrow')
		expect(container.querySelectorAll('i')).toHaveLength(SLOTS)
		expect(container.textContent).toBe('narrow'.repeat(SLOTS))
		// Once to hydrate and once for the new value; it was once more for every slot.
		expect(hosts).toBeLessThan(5)
	})

	it('holds query answers until the page has hydrated', async () => {
		hydration.expectHydration()
		const client = createQueryClient()
		let settled = false
		const answer = client.fetchQuery({ queryKey: ['a'], queryFn: async () => 'answer' })
		void answer.then(() => (settled = true))
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(settled).toBe(false)
		container.innerHTML = renderToString(<hydration.HydrationMark />)
		await act(async () => {
			root = hydrateRoot(container, <hydration.HydrationMark />)
		})
		expect(await answer).toBe('answer')
	})

	it('answers at once where nothing is being hydrated', async () => {
		const { useHydrated } = hydration
		const Page = () => {
			const { data } = useQuery({ queryKey: ['b'], queryFn: async () => 'answer' })
			return <p>{`${useHydrated()} ${data}`}</p>
		}
		const { createRoot } = await import('react-dom/client')
		await act(async () => {
			root = createRoot(container)
			root.render(
				<QueryClientProvider client={createQueryClient()}>
					<Page />
				</QueryClientProvider>,
			)
		})
		await vi.waitFor(() => expect(container.textContent).toBe('true answer'))
	})
})

// The home page's right column (`home.sidebar`): the slot components of the running extensions
// that registered for it, in the host's order (weather, then hot topics), once their data arrives.
import { I18nProvider } from '@lingui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ViewerCategoryDto } from '@pluxum/domain'
import { WebHostProvider } from '@pluxum/sdk/web'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'
import { HomeSidebarSlots } from '../app/slots/slots'

beforeAll(loadWebPlugins)

const BOARD: ViewerCategoryDto = {
	id: 'c1',
	slug: 'general',
	name: 'General',
	description: '',
	position: 0,
	kind: 'board',
	threadCount: 0,
	postCount: 0,
	can: { createThread: true, reply: true },
}

describe('home sidebar', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		vi.stubGlobal('fetch', (input: string) => {
			const { pathname } = new URL(input, 'http://localhost')
			if (pathname === '/api/forum/ext/forum-tags/hot') {
				return Promise.resolve(Response.json({ items: [{ name: '话题', threads: 3 }] }))
			}
			if (pathname === '/api/forum/ext/forum-weather/all') {
				return Promise.resolve(
					Response.json({
						items: [{ categoryId: 'c1', level: 'hot', last24h: 40, dailyAverage: 10 }],
					}),
				)
			}
			return Promise.resolve(Response.json(null, { status: 404 }))
		})
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		container.remove()
	})

	async function render(uiSlots: ReadonlyArray<{ slot: string; extId: string }>) {
		const router = createMemoryRouter(
			[
				{
					id: 'root',
					path: '/',
					loader: () => ({ meta: { viewer: { user: null }, extensions: [], uiSlots } }),
					Component: Outlet,
					children: [
						{
							id: 'routes/forum-stage',
							path: '',
							loader: () => ({ categories: [BOARD] }),
							Component: HomeSidebarSlots,
						},
					],
				},
			],
			{ initialEntries: ['/'] },
		)
		const root = createRoot(container)
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<QueryClientProvider client={new QueryClient()}>
						<WebHostProvider bridge={webHostBridge}>
							<RouterProvider router={router} />
						</WebHostProvider>
					</QueryClientProvider>
				</I18nProvider>,
			)
		})
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 30))
		})
		return root
	}

	it('registers weather and hot topics for home.sidebar', () => {
		for (const extId of ['forum-weather', 'forum-tags']) {
			expect(typeof webPluginSpec(extId)?.slots?.['home.sidebar']).toBe('function')
		}
	})

	it('draws the weather summary and the hot topics of the extensions that run', async () => {
		const root = await render([
			{ slot: 'home.sidebar', extId: 'forum-tags' },
			{ slot: 'home.sidebar', extId: 'forum-weather' },
		])
		const headings = [...container.querySelectorAll('h2')].map((heading) => heading.textContent)
		expect(headings).toEqual(['版块天气', '热门话题'])
		await act(async () => root.unmount())
	})

	it('draws nothing for an extension that does not run', async () => {
		const root = await render([{ slot: 'home.sidebar', extId: 'forum-tags' }])
		expect([...container.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual([
			'热门话题',
		])
		await act(async () => root.unmount())
	})
})

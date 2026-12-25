// The side panel: notifications beside whatever is on screen, on wide screens only.
import { I18nProvider } from '@lingui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { WebHostProvider } from '@pluxum/sdk/web'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	SidePanel,
	useAnimatedSidePanel,
	useOpenSidePanel,
	useSidePanelLifetime,
} from '../app/components/shell/side-panel'
import { openSidePanel } from '../app/components/shell/side-panel-state'
import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins } from '../app/lib/web-plugins'

const ann = { id: 'u1', handle: 'ann', displayName: 'Ann' }
const meta = {
	uiSlots: [],
	extensions: ['forum-notifications'],
	viewer: { user: ann, roles: [], permissions: [] },
	auth: { loginAvailable: true },
}
let wide = true

function Shell() {
	const { pathname } = useLocation()
	useSidePanelLifetime(pathname)
	const panel = useOpenSidePanel(pathname)
	return (
		<>
			{panel !== null && <SidePanel panel={panel} />}
			<main>reading</main>
		</>
	)
}

function AnimatedShell() {
	const { pathname } = useLocation()
	useSidePanelLifetime(pathname)
	const panel = useOpenSidePanel(pathname)
	const animated = useAnimatedSidePanel(panel, pathname, false)
	return (
		<>
			{animated.rendered !== null && (
				<SidePanel
					panel={animated.rendered}
					open={animated.open}
					entering={animated.entering}
					collapseWidth={animated.collapseWidth}
					onExitEnd={animated.onExitEnd}
				/>
			)}
			<main>reading</main>
		</>
	)
}

beforeAll(loadWebPlugins)

describe('side panel', () => {
	let container: HTMLDivElement
	let root: Root
	let router: ReturnType<typeof createMemoryRouter>

	beforeEach(async () => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		wide = true
		vi.stubGlobal('matchMedia', (media: string) => ({
			media,
			matches: wide && media.includes('min-width'),
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		}))
		vi.stubGlobal('fetch', () =>
			Promise.resolve(
				Response.json({
					items: [
						{
							id: 'n1',
							recipientId: 'u1',
							kind: 'reply',
							title: 'Notice n1',
							titleKey: null,
							titleParams: null,
							body: 'Somebody replied',
							path: '/t/1',
							threadId: '1',
							postId: null,
							actor: ann,
							read: false,
							readAt: null,
							createdAt: '2026-12-01T00:00:00.000Z',
						},
					],
					page: 1,
					pageSize: 20,
					total: 1,
					unreadCount: 1,
				}),
			),
		)
		container = document.createElement('div')
		document.body.append(container)
		router = createMemoryRouter(
			[{ id: 'root', path: '*', loader: () => ({ meta }), Component: Shell }],
			{ initialEntries: ['/c/general'] },
		)
		root = createRoot(container)
		await act(async () => {
			root.render(
				<QueryClientProvider client={new QueryClient()}>
					<I18nProvider i18n={createI18n()}>
						<WebHostProvider bridge={webHostBridge}>
							<RouterProvider router={router} />
						</WebHostProvider>
					</I18nProvider>
				</QueryClientProvider>,
			)
		})
	})
	afterEach(async () => {
		await act(async () => {
			openSidePanel(null)
			root.unmount()
		})
		container.remove()
		vi.unstubAllGlobals()
	})

	const pane = () => container.querySelector('[data-side-panel-pane]')

	it('lists the notifications beside the page and closes with Escape', async () => {
		expect(pane()).toBeNull()
		await act(async () => openSidePanel('/notifications'))
		await vi.waitFor(() => expect(pane()?.textContent).toContain('Notice n1'))
		expect(container.querySelector('main')?.textContent).toBe('reading')
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
		})
		expect(pane()).toBeNull()
	})

	it('closes when the page changes, except for what its own list opens', async () => {
		await act(async () => openSidePanel('/notifications'))
		await vi.waitFor(() => expect(pane()?.textContent).toContain('Notice n1'))
		await act(async () => {
			pane()?.querySelector<HTMLAnchorElement>('a[data-thread-link]')?.click()
		})
		await vi.waitFor(() => expect(router.state.location.pathname).toBe('/t/1'))
		expect(pane()).not.toBeNull()
		// Another page of the same place is not a move away.
		await act(async () => router.navigate('/t/1?page=2'))
		expect(pane()).not.toBeNull()
		await act(async () => router.navigate('/admin/overview'))
		expect(pane()).toBeNull()
		await act(async () => router.navigate('/t/1'))
		expect(pane()).toBeNull()
	})

	it('stays shut on a phone and for a page that has no panel', async () => {
		await act(async () => openSidePanel('/messages'))
		expect(pane()).toBeNull()
		await act(async () => openSidePanel(null))
		wide = false
		await act(async () => openSidePanel('/notifications'))
		expect(pane()).toBeNull()
	})

	it('keeps the panel mounted to animate closing on the same page, then unmounts', async () => {
		const animatedRouter = createMemoryRouter(
			[{ id: 'root', path: '*', loader: () => ({ meta }), Component: AnimatedShell }],
			{ initialEntries: ['/c/general'] },
		)
		await act(async () => {
			root.render(
				<QueryClientProvider client={new QueryClient()}>
					<I18nProvider i18n={createI18n()}>
						<WebHostProvider bridge={webHostBridge}>
							<RouterProvider router={animatedRouter} />
						</WebHostProvider>
					</I18nProvider>
				</QueryClientProvider>,
			)
		})
		await act(async () => openSidePanel('/notifications'))
		await vi.waitFor(() => expect(pane()?.textContent).toContain('Notice n1'))
		await act(async () => openSidePanel(null))
		// Still mounted with inert + collapsed width while the close animation plays.
		expect(pane()).not.toBeNull()
		expect(pane()?.hasAttribute('inert')).toBe(true)
		expect(pane()?.className).toContain('w-0')
		await vi.waitFor(() => expect(pane()).toBeNull())
	})
})

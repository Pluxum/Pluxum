// The market's entry in the main navigation: there for everyone while this site runs a market.
import { I18nProvider } from '@lingui/react'
import type { MetaDto } from '@pluxum/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HotkeysProvider } from '@tanstack/react-hotkeys'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MobileNavButton } from '../app/components/shell/mobile-nav-drawer'
import { ForumRail } from '../app/components/shell/rail/rail'
import { appHotkeys } from '../app/lib/hotkeys'
import { createI18n } from '../app/lib/i18n'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
	vi.stubGlobal('matchMedia', () => ({
		matches: false,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	}))
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
})
afterEach(async () => {
	await act(async () => root.unmount())
	container.remove()
	vi.unstubAllGlobals()
})

async function open(pathname: string, extensions: string[]) {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields the navigation reads
	const meta = {
		site: { name: 'Pluxum', brand: { logo: null, icon: null, social: null } },
		uiSlots: [],
		extensions,
		stream: null,
		search: { available: false },
		viewer: { user: null, roles: [], permissions: [], can: {} },
		auth: { loginAvailable: true, provider: false, providerLabel: null, password: true },
	} as unknown as MetaDto
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields the navigation reads
	const rootData = { meta } as unknown as Parameters<typeof ForumRail>[0]['root']
	const Frame = () => (
		<>
			<ForumRail
				categories={[]}
				activeSlug={undefined}
				canManageCategories={false}
				pathname={pathname}
				root={rootData}
				mode="full"
				preference="full"
			/>
			<MobileNavButton meta={meta} />
		</>
	)
	const router = createMemoryRouter(
		[{ id: 'root', path: '*', loader: () => ({ meta }), Component: Frame }],
		{ initialEntries: [pathname] },
	)
	await act(async () => {
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<I18nProvider i18n={createI18n()}>
					<HotkeysProvider appHotkeys={appHotkeys}>
						<RouterProvider router={router} />
					</HotkeysProvider>
				</I18nProvider>
			</QueryClientProvider>,
		)
	})
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 20))
	})
	await act(async () => {
		document.querySelector<HTMLButtonElement>('button[aria-label="导航菜单"]')?.click()
	})
}

/** The market's links, on the rail and in the phone's menu, by whether each is the current page. */
const entries = () =>
	[...document.querySelectorAll('a[href="/market"]')].map((link) => [
		link.textContent,
		link.getAttribute('aria-current'),
	])

describe('the market in the main navigation', () => {
	it('is there for guests, and current on every page of the market', async () => {
		await open('/market/p/hello', ['forum-market'])
		expect(entries()).toEqual([
			['插件市场', 'page'],
			['插件市场', 'page'],
		])
	})

	it('is not current elsewhere', async () => {
		await open('/', ['forum-market'])
		expect(entries()).toEqual([
			['插件市场', null],
			['插件市场', null],
		])
	})

	it('is missing on a site without a market', async () => {
		await open('/', [])
		expect(entries()).toEqual([])
	})
})

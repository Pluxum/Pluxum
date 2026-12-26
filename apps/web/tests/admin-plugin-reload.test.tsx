// Changing the plugin set reloads the page; what the admin just did must still be reported.
import { I18nProvider } from '@lingui/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { keepNoticeAcrossReload, takeReloadNotice } from '../app/lib/reload-notice'
import type { AdminOutlet } from '../app/routes/admin'
import AdminPluginRoute from '../app/routes/admin-plugin'
import AdminPluginsRoute from '../app/routes/admin-plugins'

type ModuleProps = Parameters<typeof AdminPluginRoute>[0]
type ListProps = Parameters<typeof AdminPluginsRoute>[0]

const greeter: ModuleProps['loaderData']['plugin'] = {
	id: 'greeter',
	status: 'running',
	enabled: true,
	installed: {
		packageName: '@acme/greeter',
		versions: [
			{ version: '1.1.0', installedAt: '2026-12-02T00:00:00.000Z', active: true },
			{ version: '1.0.0', installedAt: '2026-12-01T00:00:00.000Z', active: false },
		],
		advisories: [],
		quarantined: false,
	},
}

const outlet: AdminOutlet = {
	entries: [],
	layout: { groups: [] },
	saveLayout: () => {},
	installAvailable: true,
	installsFromMarket: false,
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
	window.sessionStorage.clear()
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
	vi.stubGlobal('fetch', async () => Response.json({ ok: true }))
})

afterEach(async () => {
	await act(async () => root.unmount())
	container.remove()
	vi.unstubAllGlobals()
})

/**
 * Opens a module's page or the list. A second load of anything never answers: that is the page
 * reload taking over.
 */
async function open(path: '/admin/plugins/greeter' | '/admin/plugins') {
	let loads = 0
	const loader = () => {
		loads += 1
		return loads > 1 ? new Promise<null>(() => undefined) : null
	}
	const moduleData: ModuleProps['loaderData'] = {
		plugin: greeter,
		plugins: [greeter],
		safeMode: false,
		restartSuggested: false,
		boards: undefined,
		pageConflicts: {},
		sudo: { active: true, remainingMs: 60_000, methods: ['password'] },
		sudoCallback: null,
	}
	const listData: ListProps['loaderData'] = { status: null }
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the pages read only `loaderData`
	const moduleProps = { loaderData: moduleData } as ModuleProps
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above
	const listProps = { loaderData: listData } as ListProps
	const router = createMemoryRouter(
		[
			{
				path: '/admin',
				element: <Outlet context={outlet} />,
				children: [
					{
						path: 'plugins',
						loader,
						HydrateFallback: () => null,
						element: <AdminPluginsRoute {...listProps} />,
					},
					{
						path: 'plugins/:pluginId',
						loader,
						HydrateFallback: () => null,
						element: <AdminPluginRoute {...moduleProps} />,
					},
				],
			},
		],
		{ initialEntries: [path] },
	)
	await act(async () => {
		root.render(
			<I18nProvider i18n={createI18n()}>
				<RouterProvider router={router} />
			</I18nProvider>,
		)
	})
}

async function reopen(path: Parameters<typeof open>[0]) {
	await act(async () => root.unmount())
	root = createRoot(container)
	await open(path)
}

async function click(label: string) {
	const found = [...document.querySelectorAll('button')].filter(
		(element) => element.textContent?.trim() === label,
	)
	const last = found.at(-1)
	if (!last) throw new Error(`No button "${label}"`)
	await act(async () => last.click())
}

const text = () => container.textContent

describe('messages across a plugin reload', () => {
	it('reports a switched version once the page is back, and only once', async () => {
		await open('/admin/plugins/greeter')
		await click('切换到此版本')
		await click('切换')
		await reopen('/admin/plugins/greeter')
		expect(text()).toContain('已切换到 v1.0.0')
		await reopen('/admin/plugins/greeter')
		expect(text()).not.toContain('已切换到 v1.0.0')
	})

	it('reports an uninstalled plugin above the list', async () => {
		await open('/admin/plugins/greeter')
		await click('卸载')
		await click('卸载')
		await reopen('/admin/plugins')
		expect(text()).toContain('模块 greeter 已卸载')
	})

	it('forgets the message when the page did not reload', async () => {
		await keepNoticeAcrossReload({ pluginId: null, message: 'x' }, async () => {})
		expect(takeReloadNotice()).toBeNull()
	})

	it('ignores stored data of another shape', () => {
		window.sessionStorage.setItem('pluxum:admin-plugin-notice', '{"pluginId":1}')
		expect(takeReloadNotice()).toBeNull()
		window.sessionStorage.setItem('pluxum:admin-plugin-notice', 'nonsense')
		expect(takeReloadNotice()).toBeNull()
	})
})

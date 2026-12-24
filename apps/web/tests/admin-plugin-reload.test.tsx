// Changing the plugin set reloads the page; what the admin just did must still be reported.
import { I18nProvider } from '@lingui/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { keepNoticeAcrossReload, takeReloadNotice } from '../app/lib/reload-notice'
import AdminPluginsRoute from '../app/routes/admin-plugins'

type PageProps = Parameters<typeof AdminPluginsRoute>[0]
type Plugins = PageProps['loaderData']['plugins']

const greeter: Plugins[number] = {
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

/** Opens the page; `refresh` stands for loading new data after the first load. */
async function open(plugins: Plugins, refresh: () => Promise<void> | void = () => {}) {
	let loads = 0
	const loaderData: PageProps['loaderData'] = {
		epoch: 1,
		safeMode: false,
		restartSuggested: false,
		plugins,
		pageConflicts: {},
		installAvailable: true,
		safetyList: null,
		sudo: { active: true, remainingMs: 60_000, methods: ['password'] },
		sudoCallback: null,
		initialPlugin: '',
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the page reads only `loaderData`
	const props = { loaderData } as PageProps
	const router = createMemoryRouter(
		[
			{
				path: '/admin/plugins',
				loader: async () => {
					loads += 1
					if (loads > 1) await refresh()
					return null
				},
				HydrateFallback: () => null,
				element: <AdminPluginsRoute {...props} />,
			},
		],
		{ initialEntries: ['/admin/plugins?plugin=greeter'] },
	)
	await act(async () => {
		root.render(
			<I18nProvider i18n={createI18n()}>
				<RouterProvider router={router} />
			</I18nProvider>,
		)
	})
}

async function reopen(plugins: Plugins) {
	await act(async () => root.unmount())
	root = createRoot(container)
	await open(plugins)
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

/** The reload took over: the data request never answers. */
const reloads = () => new Promise<void>(() => undefined)

describe('messages across a plugin reload', () => {
	it('reports a switched version once the page is back, and only once', async () => {
		await open([greeter], reloads)
		await click('切换到此版本')
		await click('切换')
		await reopen([greeter])
		expect(text()).toContain('已切换到 v1.0.0')
		await reopen([greeter])
		expect(text()).not.toContain('已切换到 v1.0.0')
	})

	it('reports an uninstalled plugin above the list', async () => {
		await open([greeter], reloads)
		await click('卸载')
		await click('卸载')
		await reopen([])
		expect(text()).toContain('插件 greeter 已卸载')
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

describe('the plugin list beside a plugin', () => {
	it('stays while plugins are switched and the open one is marked', async () => {
		const cache: Plugins[number] = { id: 'cache', status: 'running', enabled: true }
		await open([greeter, cache])
		const list = container.querySelector('[data-nested-pane]')
		const marked = () =>
			list?.querySelector('[aria-current="true"]')?.getAttribute('data-plugin-row')
		expect(list?.querySelectorAll('[data-plugin-row]')).toHaveLength(2)
		expect(marked()).toBe('greeter')
		await act(async () => list?.querySelector<HTMLElement>('[data-plugin-row="cache"]')?.click())
		expect(container.querySelector('[data-nested-pane]')).toBe(list)
		expect(marked()).toBe('cache')
		// Escape closes the plugin and leaves the list.
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
		})
		expect(marked()).toBeUndefined()
		expect(list?.querySelectorAll('[data-plugin-row]')).toHaveLength(2)
	})
})

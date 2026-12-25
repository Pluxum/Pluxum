// The plugin market browser and plugin detail pages in /admin, consuming a static registry.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@lingui/react'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MarketBrowser, MarketColumn } from '../app/components/admin/market-browser'
import { createI18n } from '../app/lib/i18n'
import type { MarketEntry, MarketPlugin } from '../app/lib/market'
import {
	clientMarketUrl,
	DEFAULT_MARKET_URL,
	hasClientMarket,
	publicMarketEnabled,
} from '../app/lib/market.server'
import { MarketPluginView } from '../app/routes/admin-market-plugin'
import { matchedIds } from './fixtures/page-harness'

const LISTED: MarketEntry = {
	id: 'hello',
	package: 'pluxum-plugin-hello',
	title: { 'zh-CN': '问候', en: 'Greeter' },
	description: '打个招呼',
	version: '1.1.0',
	engine: '^1.0.0',
	publishedAt: '2026-12-20T00:00:00.000Z',
	reviewed: true,
	deprecated: null,
	advisory: null,
	compatible: true,
	installedVersion: null,
	upgrade: false,
}

const PLUGIN: MarketPlugin = {
	...LISTED,
	repositoryUrl: 'https://github.com/acme/hello',
	url: null,
	publisher: 'GitHub Actions',
	capabilities: { network: ['api.example.com'], database: true },
	hasBrowserCode: true,
	totalBytes: 4096,
	versions: [{ version: '1.1.0', publishedAt: null, reviewed: true, advisory: null }],
	advisories: [],
	readme: { html: '<p>Hello README</p>', truncated: false },
}

let container: HTMLDivElement
let root: Root | null = null

beforeEach(() => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
	container = document.createElement('div')
	document.body.append(container)
})

afterEach(async () => {
	if (root) {
		await act(async () => root?.unmount())
		root = null
	}
	container.remove()
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
})

const text = () => container.textContent ?? ''

async function click(label: string) {
	const target = [...container.querySelectorAll('button, a')].find(
		(node) => node.textContent?.trim() === label,
	)
	expect(target, `button or link "${label}"`).toBeDefined()
	await act(async () => {
		target?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
	})
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 20))
	})
}

describe('the registry address a site uses', () => {
	it('defaults to the official registry, allows custom URLs, and supports explicit disable', () => {
		vi.stubEnv('PLUXUM_MARKET_URL', '')
		expect(clientMarketUrl()).toBe(DEFAULT_MARKET_URL)
		expect(hasClientMarket()).toBe(true)

		vi.stubEnv('PLUXUM_MARKET_URL', 'https://m.test')
		expect(clientMarketUrl()).toBe('https://m.test')
		expect(hasClientMarket()).toBe(true)

		for (const disabled of ['none', 'OFF', 'false', '0']) {
			vi.stubEnv('PLUXUM_MARKET_URL', disabled)
			expect(clientMarketUrl()).toBeUndefined()
			expect(hasClientMarket()).toBe(false)
			expect(publicMarketEnabled()).toBe(false)
		}

		vi.stubEnv('PLUXUM_MARKET_URL', '')
		vi.stubEnv('PLUXUM_PUBLIC_MARKET', '')
		expect(publicMarketEnabled()).toBe(false)
		vi.stubEnv('PLUXUM_PUBLIC_MARKET', 'true')
		expect(publicMarketEnabled()).toBe(true)
	})
})

describe('the public /market routes', () => {
	it('matches the public catalogue and plugin detail routes', () => {
		expect(matchedIds('/market')).toContain('routes/market')
		expect(matchedIds('/market/p/guestbook')).toEqual([
			'routes/forum-stage',
			'routes/market',
			'routes/market-plugin',
		])
	})
})

describe('the market in /admin', () => {
	let address: string
	let asked: Array<{ url: string; body: unknown }>

	async function draw(
		element: ReactNode,
		answer: (url: string) => Response,
		path = '/admin/market',
	) {
		asked = []
		vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
			asked.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
			return answer(url)
		})
		root = createRoot(container)
		const router = createMemoryRouter([{ path: '*', element }], { initialEntries: [path] })
		router.subscribe(({ location }) => {
			address = location.pathname + location.search
		})
		await act(async () => {
			root?.render(
				<QueryClientProvider client={new QueryClient()}>
					<I18nProvider i18n={createI18n()}>
						<RouterProvider router={router} />
					</I18nProvider>
				</QueryClientProvider>,
			)
		})
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20))
		})
	}
	const browse = (answer: (url: string) => Response, path?: string) =>
		draw(<MarketBrowser />, answer, path)

	it('has its own page for each plugin', () => {
		expect(matchedIds('/admin/market/p/hello')).toContain('routes/admin-market-plugin')
	})

	it('offers what fits this site, and says what it has already', async () => {
		const items = [
			{ ...LISTED, installedVersion: '1.0.0', upgrade: true },
			{ ...LISTED, package: 'same', installedVersion: LISTED.version },
			{ ...LISTED, package: 'later', compatible: false },
		]
		await browse(() => Response.json({ items, total: 3, pageSize: 20 }))
		expect(text()).toContain('已安装 v1.0.0')
		expect(text()).toContain('升级到 v1.1.0')
		expect(text()).toContain('已安装，去管理')
		expect(text()).toContain('需要其他版本的 Pluxum')
		expect(container.querySelector('a[href="/admin/market/p/hello"]')).not.toBeNull()
	})

	it('searches for what the address says', async () => {
		await browse(
			() => Response.json({ items: [], total: 0, pageSize: 20 }),
			'/admin/market?q=chat&page=2',
		)
		expect(asked[0]?.url).toBe('/api/forum/admin/plugin-market?q=chat&page=2')
		expect(text()).toContain('清除搜索')
	})

	it('lists the same page beside an open plugin', async () => {
		await draw(
			<MarketColumn openId="hello" />,
			() => Response.json({ items: [LISTED], total: 1, pageSize: 20 }),
			'/admin/market/p/hello?q=chat&page=2',
		)
		expect(asked[0]?.url).toBe('/api/forum/admin/plugin-market?q=chat&page=2')
		expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe(
			'/admin/market/p/hello?q=chat&page=2',
		)
		expect(container.querySelector('h2 a')?.getAttribute('href')).toBe(
			'/admin/market?q=chat&page=2',
		)
	})

	it('says when the market cannot be reached, and offers the other way', async () => {
		await browse(() => new Response(null, { status: 502 }))
		expect(text()).toContain('无法连接模块目录')
		expect(container.querySelector('a[href="/admin/plugins/install"]')).not.toBeNull()
	})

	it('installs the version the page shows, omits external market link when unset, and shows README', async () => {
		await draw(<MarketPluginView plugin={PLUGIN} />, () =>
			Response.json({ reviewId: 'r1' }, { status: 201 }),
		)
		expect(text()).toContain('api.example.com')
		expect(text()).toContain('Hello README')
		expect(text()).not.toContain('在目录查看')
		await click('安装')
		expect(asked).toEqual([
			{
				url: '/api/forum/admin/plugin-reviews',
				body: { name: LISTED.package, version: LISTED.version },
			},
		])
		expect(address).toBe(
			'/admin/plugins/install?review=r1&name=pluxum-plugin-hello&version=1.1.0&market=hello',
		)
	})

	it('shows optional registry page link when provided', async () => {
		await draw(
			<MarketPluginView plugin={PLUGIN} publicPage="https://registry.pluxum.dev/plugins/hello" />,
			() => Response.json({ reviewId: 'r1' }, { status: 201 }),
		)
		expect(text()).toContain('在目录查看')
		expect(
			container.querySelector('a[href="https://registry.pluxum.dev/plugins/hello"]'),
		).not.toBeNull()
	})

	it('lets admins install another listed version and shows advisory severity', async () => {
		const plugin: MarketPlugin = {
			...PLUGIN,
			installedVersion: '1.1.0',
			versions: [
				{ version: '1.1.0', publishedAt: null, reviewed: true, advisory: null },
				{ version: '1.0.0', publishedAt: null, reviewed: false, advisory: 'vulnerable' },
			],
		}
		await draw(<MarketPluginView plugin={plugin} />, () =>
			Response.json({ reviewId: 'r2' }, { status: 201 }),
		)
		expect(text()).toContain('当前版本')
		expect(text()).toContain('有安全漏洞')
		await click('安装此版本')
		expect(asked).toEqual([
			{
				url: '/api/forum/admin/plugin-reviews',
				body: { name: LISTED.package, version: '1.0.0' },
			},
		])
		expect(address).toBe(
			'/admin/plugins/install?review=r2&name=pluxum-plugin-hello&version=1.0.0&market=hello',
		)
	})

	it('says beside the button why a package could not be fetched', async () => {
		await draw(<MarketPluginView plugin={PLUGIN} />, () =>
			Response.json({ error: { code: 'ADVISORY_BLOCKED', message: 'PXA-1' } }, { status: 409 }),
		)
		await click('安装')
		expect(text()).toContain('这个版本已被召回，不能安装: PXA-1')
	})
})

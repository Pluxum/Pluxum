// The market's pages from `@pluxum/market/web`, and the search other forums have in /admin.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@lingui/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
	Catalog,
	HeldVersion,
	PluginDetail,
	ReviewDesk,
} from '../../../plugins/market/src/contract'
import { workflowFor } from '../../../plugins/market/src/web/listing'
import { MarketBrowser } from '../app/components/admin/market-browser'
import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { createI18n } from '../app/lib/i18n'
import { marketApiOrigin, marketPagesOrigin } from '../app/lib/market.server'
import { loadWebPlugins } from '../app/lib/web-plugins'
import { failureOf, matchedIds, renderPage, runPage, statusOf } from './fixtures/page-harness'

const ENTRY: Catalog['items'][number] = {
	id: 'hello',
	package: 'pluxum-plugin-hello',
	title: { 'zh-CN': '问候', en: 'Greeter' },
	description: '打个招呼',
	category: null,
	version: '1.1.0',
	engine: '^1.0.0',
	publishedAt: '2026-12-20T00:00:00.000Z',
	repositoryUrl: 'https://github.com/acme/hello',
	reviewed: true,
	deprecated: null,
	advisory: null,
}
const DETAIL: PluginDetail = {
	...ENTRY,
	publisher: 'GitHub Actions',
	capabilities: { network: ['api.example.com'], database: true },
	hasBrowserCode: true,
	totalBytes: 4096,
	versions: [{ version: '1.1.0', publishedAt: null, reviewed: true, advisory: null }],
	advisories: [],
}
const HELD: HeldVersion = {
	package: ENTRY.package,
	id: 'hello',
	version: '1.2.0',
	previous: '1.1.0',
	title: ENTRY.title,
	description: '',
	publisher: 'GitHub Actions',
	publishedAt: null,
	repositoryUrl: ENTRY.repositoryUrl,
	engine: '^1.0.0',
	capabilities: {},
	hasBrowserCode: false,
	totalBytes: 10,
	findings: [{ code: 'new-network', detail: 'b.example' }],
}
const DESK: ReviewDesk = {
	held: [HELD],
	reports: [],
	advisories: [
		{
			id: 'PXA-3',
			package: 'bad-one',
			versions: '*',
			level: 'malicious',
			reason: { 'zh-CN': '窃取令牌' },
			publishedAt: '2026-12-20T00:00:00.000Z',
		},
	],
	failing: [],
	safetyList: {
		sequence: 7,
		issuedAt: '2026-12-22T00:00:00.000Z',
		key: 'market:abc',
		url: 'https://market.test/list.jws',
	},
}

let permissions: string[]
let container: HTMLDivElement
let root: Root | undefined
const posts: Array<{ url: string; body: unknown }> = []
const meta = () => ({
	uiSlots: [],
	extensions: ['forum-market'],
	viewer: { user: { id: 'u1', handle: 'ann', displayName: 'Ann' }, roles: [], permissions },
	auth: { loginAvailable: true, provider: true, providerLabel: null, password: false },
})

beforeAll(loadWebPlugins)
beforeEach(() => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
	permissions = []
	posts.length = 0
	container = document.createElement('div')
	document.body.append(container)
	setInProcessApiFetch(async (request) => {
		const { pathname, searchParams } = new URL(request.url)
		const ext = '/api/forum/ext/forum-market'
		if (pathname === '/api/forum/meta') return Response.json(meta())
		if (pathname === `${ext}/search`) {
			const items = searchParams.get('q') === 'none' ? [] : [ENTRY]
			const waiting = permissions.includes('market.review') ? 2 : undefined
			return Response.json({ items, total: items.length, pageSize: 20, waiting })
		}
		if (pathname === `${ext}/plugin` && searchParams.get('id') === 'hello') {
			return Response.json(DETAIL)
		}
		if (pathname === `${ext}/listing-info`) return Response.json({ origin: 'https://market.test' })
		if (pathname === `${ext}/desk`) return Response.json(DESK)
		return Response.json({ error: { code: 'not_found', message: 'missing' } }, { status: 404 })
	})
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		posts.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
		return Response.json({ ok: true })
	})
})
afterEach(async () => {
	await act(async () => root?.unmount())
	root = undefined
	container.remove()
	vi.unstubAllGlobals()
})

async function open(path: string) {
	;({ root } = await renderPage(container, path, meta()))
}
const text = () => container.textContent
const click = async (label: string) => {
	const found = [...document.querySelectorAll('button')].findLast(
		(element) => element.textContent?.trim() === label,
	)
	if (!found) throw new Error(`No button "${label}"`)
	await act(async () => found.click())
}

describe('market pages', () => {
	it('lists plugins and opens one', async () => {
		expect(matchedIds('/market/p/hello')).toContain('routes/plugin-page-3')
		await open('/market')
		expect(text()).toContain('问候')
		expect(text()).toContain('已审核')
		expect(container.querySelector('a[href="/market/p/hello"]')).not.toBeNull()
	})

	it('says when nothing matches, and answers 404 for an unknown plugin', async () => {
		await open('/market?q=none')
		expect(text()).toContain('没有找到插件')
		expect(statusOf(await failureOf(runPage('/market/p/nope')))).toBe(404)
	})

	it('shows what a plugin declares and takes a report', async () => {
		await open('/market/p/hello')
		expect(text()).toContain('api.example.com')
		expect(text()).toContain('解压后 4 KB')
		await click('举报')
		const field = document.querySelector('textarea')
		if (!field) throw new Error('no reason field')
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
				field,
				'它挖矿',
			)
			field.dispatchEvent(new Event('input', { bubbles: true }))
		})
		await click('提交举报')
		expect(posts).toEqual([
			{ url: '/api/forum/ext/forum-market/report', body: { id: 'hello', reason: '它挖矿' } },
		])
		expect(text()).toContain('已举报')
	})

	it('copies the package name', async () => {
		const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined)
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
		await open('/market/p/hello')
		const button = container.querySelector<HTMLButtonElement>('button[aria-label="复制包名"]')
		await act(async () => button?.click())
		expect(writeText).toHaveBeenCalledWith(ENTRY.package)
		expect(text()).toContain('已复制')
		Reflect.deleteProperty(navigator, 'clipboard')
	})

	it('gives authors a workflow for this market', async () => {
		await open('/market/submit')
		expect(text()).toContain('MARKET: https://market.test')
		expect(workflowFor('https://m.test')).toContain('ACTION: ${{ inputs.action }}')
	})

	it('leads reviewers to the review desk', async () => {
		await open('/market')
		expect(container.querySelector('a[href="/admin/market/review"]')).toBeNull()
		await act(async () => root?.unmount())
		permissions = ['market.review']
		await open('/market')
		expect(container.querySelector('a[href="/admin/market/review"]')?.textContent).toBe(
			'插件审核2 项待处理',
		)
	})

	it('keeps the review desk to reviewers', async () => {
		await open('/admin/market/review')
		expect(text()).toContain('没有权限审核插件')
	})

	it('shows why a version is held and lists it once approved', async () => {
		permissions = ['market.review']
		await open('/admin/market/review')
		expect(text()).toContain('v1.1.0 → v1.2.0')
		expect(text()).toContain('新增联网地址: b.example')
		expect(text()).toContain('PLUXUM_SAFETY_LIST_KEYS=market:abc')
		await click('通过并上架')
		expect(posts).toEqual([
			{
				url: '/api/forum/ext/forum-market/decide',
				body: { package: ENTRY.package, version: '1.2.0', approve: true, note: '' },
			},
		])
	})

	it('asks before a recall is withdrawn', async () => {
		permissions = ['market.review']
		await open('/admin/market/review')
		await click('撤销召回')
		expect(posts).toEqual([])
		expect(document.body.textContent).toContain('撤销召回 PXA-3？')
		await click('撤销召回')
		expect(posts).toEqual([
			{ url: '/api/forum/ext/forum-market/withdraw-recall', body: { id: 'PXA-3' } },
		])
	})
})

const useMarket = (settings: Record<string, string>) => {
	for (const name of ['PLUXUM_MARKET_URL', 'PLUXUM_MARKET_SERVER', 'HOST', 'PORT']) {
		vi.stubEnv(name, settings[name] ?? '')
	}
	return [marketPagesOrigin(), marketApiOrigin()]
}

describe('the market a forum uses', () => {
	afterEach(() => vi.unstubAllEnvs())

	it('is the one it is pointed at, else the one it runs, else none', () => {
		expect(useMarket({})).toEqual([null, undefined])
		expect(
			useMarket({ PLUXUM_MARKET_URL: 'https://m.test', PLUXUM_MARKET_SERVER: 'true' }),
		).toEqual(['https://m.test', 'https://m.test'])
		expect(useMarket({ PLUXUM_MARKET_SERVER: 'true', HOST: '0.0.0.0', PORT: '80' })).toEqual([
			'',
			'http://127.0.0.1:80',
		])
		expect(useMarket({ PLUXUM_MARKET_SERVER: 'true', HOST: '172.31.0.1', PORT: '3100' })).toEqual([
			'',
			'http://172.31.0.1:3100',
		])
	})
})

describe('market search in /admin', () => {
	const onPick = vi.fn<(name: string) => void>()

	async function browse(answer: () => Response, origin = 'https://market.test') {
		onPick.mockClear()
		vi.stubGlobal('fetch', async () => answer())
		root = createRoot(container)
		const router = createMemoryRouter([
			{
				path: '*',
				element: <MarketBrowser marketOrigin={origin} busy={false} onPick={onPick} />,
			},
		])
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
			await new Promise((done) => setTimeout(done, 20))
		})
	}

	it('hands over the package name, and only of plugins that fit', async () => {
		const items = [
			{ ...ENTRY, compatible: true, installedVersion: '1.0.0' },
			{ ...ENTRY, package: 'same', compatible: true, installedVersion: ENTRY.version },
			{ ...ENTRY, package: 'later', compatible: false, installedVersion: null },
		]
		await browse(() => Response.json({ items, total: 3, pageSize: 20 }))
		expect(text()).toContain('已安装')
		expect(text()).toContain('需要其他版本的 Pluxum')
		expect(container.querySelector('a')?.href).toBe('https://market.test/market/p/hello')
		await click('下载并审阅')
		expect(onPick.mock.calls).toEqual([[ENTRY.package]])
	})

	it('opens plugins of its own market on this site', async () => {
		const items = [{ ...ENTRY, compatible: true, installedVersion: null }]
		await browse(() => Response.json({ items, total: 1, pageSize: 20 }), '')
		expect(container.querySelector('a')?.getAttribute('href')).toBe('/market/p/hello')
	})

	it('says when the market cannot be reached', async () => {
		await browse(() => new Response(null, { status: 502 }))
		expect(text()).toContain('暂时连不上插件市场')
	})
})

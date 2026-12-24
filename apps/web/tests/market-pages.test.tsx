// The market's pages from `@pluxum/market/web`, and the search other forums have in /admin.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@lingui/react'
import { act, type ReactNode } from 'react'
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
import { MarketBrowser, MarketColumn } from '../app/components/admin/market-browser'
import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { createI18n } from '../app/lib/i18n'
import type { MarketPlugin } from '../app/lib/market'
import { clientMarketUrl, marketEdition } from '../app/lib/market.server'
import { loadWebPlugins } from '../app/lib/web-plugins'
import { MarketPluginView } from '../app/routes/admin-market-plugin'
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
	reports: [
		{
			id: 'r1',
			package: ENTRY.package,
			listed: { id: 'hello', version: '1.1.0' },
			reason: '挖矿',
			createdAt: '2026-12-21T00:00:00.000Z',
		},
	],
	decided: [
		{
			package: 'turned-down',
			id: 'down',
			version: '0.1.0',
			title: {},
			status: 'rejected',
			note: '会上传数据',
			decidedAt: '2026-12-21T00:00:00.000Z',
		},
	],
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
let readmeUp: boolean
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
	readmeUp = true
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
		if (pathname === `${ext}/readme`) {
			if (!readmeUp) return new Response(null, { status: 503 })
			return Response.json({ html: '<p>先装再用</p>', truncated: false })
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
/** Types into the open dialog's text box. */
const write = async (value: string) => {
	const field = document.querySelector('textarea')
	if (!field) throw new Error('no text box')
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, value)
		field.dispatchEvent(new Event('input', { bubbles: true }))
	})
}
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

	it('keeps the search and page of the catalogue beside an open plugin', async () => {
		await open('/market/p/hello?q=hi&page=2')
		const side = container.querySelector('[data-side-pane]')
		expect(side?.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe(
			'/market/p/hello?q=hi&page=2',
		)
		expect(side?.querySelector<HTMLInputElement>('input[name="q"]')?.value).toBe('hi')
		expect(container.querySelector('a[aria-label="关闭"]')?.getAttribute('href')).toBe(
			'/market?q=hi&page=2',
		)
	})

	it('says when nothing matches, and answers 404 for an unknown plugin', async () => {
		await open('/market?q=none')
		expect(text()).toContain('没有找到插件')
		expect(statusOf(await failureOf(runPage('/market/p/nope')))).toBe(404)
	})

	it('shows what a plugin declares and takes a report', async () => {
		await open('/market/p/hello')
		expect(text()).toContain('api.example.com')
		expect(text()).toContain('4 KiB')
		expect(text()).toContain('含前端代码')
		await click('举报')
		await write('它挖矿')
		await click('提交举报')
		expect(posts).toEqual([
			{ url: '/api/forum/ext/forum-market/report', body: { id: 'hello', reason: '它挖矿' } },
		])
		expect(text()).toContain('已举报')
		expect(text()).toContain('举报已提交')
	})

	it('links to where the plugin is from with badges, and shows its README', async () => {
		await open('/market/p/hello')
		const badge = container.querySelector('a[href="https://github.com/acme/hello"]')
		expect(badge?.textContent).toBe('GitHubacme/hello')
		expect(
			container.querySelector('a[href="https://www.npmjs.com/package/pluxum-plugin-hello/v/1.1.0"]')
				?.textContent,
		).toBe('npmv1.1.0')
		const readme = container.querySelector('details')
		expect(readme?.open).toBe(true)
		expect(readme?.textContent).toContain('先装再用')
	})

	it('shows a plugin whose README cannot be read', async () => {
		readmeUp = false
		await open('/market/p/hello')
		expect(text()).toContain('api.example.com')
		expect(text()).not.toContain('README')
	})

	it('copies the package name', async () => {
		const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined)
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
		await open('/market/p/hello')
		await click('复制包名')
		expect(writeText).toHaveBeenCalledWith(ENTRY.package)
		expect(text()).toContain('已复制')
		expect(text()).not.toContain('安装到')
		writeText.mockRejectedValue(new Error('denied'))
		await click('复制包名已复制')
		expect(text()).toContain('复制失败，请手动复制')
		Reflect.deleteProperty(navigator, 'clipboard')
	})

	it('gives authors a workflow and lets them check listing status', async () => {
		vi.stubGlobal('fetch', async (url: string) => {
			if (url.includes('package-status?package=pluxum-plugin-hello')) {
				return Response.json({
					package: 'pluxum-plugin-hello',
					id: 'hello',
					status: 'active',
					versions: [
						{
							version: '1.2.0',
							status: 'rejected',
							reviewed: false,
							note: '权限未说明',
							publishedAt: null,
						},
					],
				})
			}
			return Response.json(
				{ error: { key: 'entity.not_found', message: 'missing' } },
				{ status: 404 },
			)
		})
		await open('/market/submit')
		expect(text()).toContain('MARKET: https://market.test')
		expect(workflowFor('https://m.test')).toContain('ACTION: ${{ inputs.action }}')
		const input = container.querySelector<HTMLInputElement>('input[aria-label="npm 包名"]')!
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
				input,
				'pluxum-plugin-hello',
			)
			input.dispatchEvent(new Event('input', { bubbles: true }))
		})
		await click('查询')
		expect(text()).toContain('v1.2.0')
		expect(text()).toContain('已拒绝')
		expect(text()).toContain('权限未说明')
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
				body: { package: ENTRY.package, version: '1.2.0', approve: true },
			},
		])
	})

	it('asks for a reason before it turns a version down', async () => {
		permissions = ['market.review']
		await open('/admin/market/review')
		await click('拒绝…')
		await click('拒绝')
		expect(posts).toEqual([])
		await write('联网地址没有说明')
		await click('拒绝')
		expect(posts.map(({ body }) => body)).toEqual([
			{ package: ENTRY.package, version: '1.2.0', approve: false, note: '联网地址没有说明' },
		])
		expect(text()).toContain(`已拒绝 ${ENTRY.package} v1.2.0`)
	})

	it('acts on a report and turns an old decision around', async () => {
		permissions = ['market.review']
		await open('/admin/market/review')
		await click('召回…')
		expect(document.querySelector<HTMLInputElement>('input[name="package"]')?.value).toBe(
			ENTRY.package,
		)
		await click('取消')
		await click('下架 v1.1.0…')
		await write('挖矿')
		await click('下架')
		expect(text()).toContain('会上传数据')
		await click('改为上架…')
		await click('上架')
		expect(posts).toEqual([
			{
				url: '/api/forum/ext/forum-market/decide',
				body: { package: ENTRY.package, version: '1.1.0', approve: false, note: '挖矿' },
			},
			{
				url: '/api/forum/ext/forum-market/resolve-report',
				body: { id: 'r1' },
			},
			{
				url: '/api/forum/ext/forum-market/decide',
				body: { package: 'turned-down', version: '0.1.0', approve: true },
			},
		])
	})

	it('keeps the question open and says why when an action fails', async () => {
		permissions = ['market.review']
		await open('/admin/market/review')
		vi.stubGlobal('fetch', async () =>
			Response.json({ error: { key: 'market.outdated', message: 'x' } }, { status: 409 }),
		)
		await click('撤销召回')
		await click('撤销召回')
		expect(document.body.textContent).toContain('这一项已经被处理过了')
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
		expect(text()).toContain('已撤销召回 PXA-3')
	})
})

const useMarket = (settings: Record<string, string>) => {
	for (const name of ['PLUXUM_MARKET_URL', 'PLUXUM_MARKET_SERVER']) {
		vi.stubEnv(name, settings[name] ?? '')
	}
	return [marketEdition(), clientMarketUrl()]
}

describe('the edition of the market a site has', () => {
	afterEach(() => vi.unstubAllEnvs())

	it('is the official one where it runs, else a client of the one it is pointed at', () => {
		const url = 'https://m.test'
		expect(useMarket({})).toEqual([null, undefined])
		expect(useMarket({ PLUXUM_MARKET_URL: url })).toEqual(['client', url])
		expect(useMarket({ PLUXUM_MARKET_SERVER: 'true' })).toEqual(['official', undefined])
		// The official site installs nothing, whatever else is set.
		expect(useMarket({ PLUXUM_MARKET_URL: url, PLUXUM_MARKET_SERVER: 'true' })).toEqual([
			'official',
			undefined,
		])
	})
})

describe('the market in /admin of other sites', () => {
	const LISTED = { ...ENTRY, compatible: true, installedVersion: null, upgrade: false }
	const PLUGIN: MarketPlugin = { ...DETAIL, ...LISTED }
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
		expect(matchedIds('/admin/market/review')).toContain('routes/admin-market-review')
	})

	it('offers what fits this site, and says what it has already', async () => {
		const items = [
			{ ...LISTED, installedVersion: '1.0.0', upgrade: true },
			{ ...LISTED, package: 'same', installedVersion: ENTRY.version },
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
		expect(text()).toContain('无法连接插件市场')
		expect(container.querySelector('a[href="/admin/plugins/install"]')).not.toBeNull()
	})

	it('installs the version the page shows, and comes back to it', async () => {
		await draw(
			<MarketPluginView plugin={PLUGIN} publicPage="https://m.test/market/p/hello" />,
			() => Response.json({ reviewId: 'r1' }, { status: 201 }),
		)
		expect(text()).toContain('api.example.com')
		await click('安装')
		expect(asked).toEqual([
			{
				url: '/api/forum/admin/plugin-reviews',
				body: { name: ENTRY.package, version: ENTRY.version },
			},
		])
		expect(address).toBe(
			'/admin/plugins/install?review=r1&name=pluxum-plugin-hello&version=1.1.0&market=hello',
		)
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
		await draw(
			<MarketPluginView plugin={plugin} publicPage="https://m.test/market/p/hello" />,
			() => Response.json({ reviewId: 'r2' }, { status: 201 }),
		)
		expect(text()).toContain('当前版本')
		expect(text()).toContain('有安全漏洞')
		await click('安装此版本')
		expect(asked).toEqual([
			{
				url: '/api/forum/admin/plugin-reviews',
				body: { name: ENTRY.package, version: '1.0.0' },
			},
		])
		expect(address).toBe(
			'/admin/plugins/install?review=r2&name=pluxum-plugin-hello&version=1.0.0&market=hello',
		)
	})

	it('says beside the button why a package could not be fetched', async () => {
		await draw(<MarketPluginView plugin={PLUGIN} publicPage="https://m.test/" />, () =>
			Response.json({ error: { code: 'ADVISORY_BLOCKED', message: 'PXA-1' } }, { status: 409 }),
		)
		await click('安装')
		expect(text()).toContain('这个版本已被召回，不能安装: PXA-1')
	})
})

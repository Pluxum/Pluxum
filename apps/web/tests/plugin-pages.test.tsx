import { msg } from '@lingui/core/macro'
import { I18nProvider } from '@lingui/react'
import type { RouteConfigEntry } from '@react-router/dev/routes'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import {
	createMemoryRouter,
	matchRoutes,
	RouterProvider,
	useLoaderData,
	type RouteObject,
} from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { loadMessages } from '../app/lib/i18n.server'
import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { resolvePluginPage } from '../app/lib/plugin-pages'
import { defineStage, resolveStage } from '../app/lib/stage'
import { loadWebPlugins, registerWebPlugin, webPluginSpecs } from '../app/lib/web-plugins'
import coreRoutes from '../app/routes'
import { loadPluginPage } from '../app/lib/plugin-pages.server'
import PluginPage, {
	handle as pluginPageHandle,
	shouldRevalidate as pluginPageShouldRevalidate,
} from '../app/routes/plugin-page'
import { FIXTURE_EXT_ID, fixtureWebPlugin } from './fixtures/plugin-pages'

const ORIGIN = 'http://localhost'

/** Extensions `/meta` lists as running; a fake in-process API answers for the forum. */
let running: string[] = []
const apiCalls: string[] = []

function installFakeApi() {
	setInProcessApiFetch((request) => {
		const url = new URL(request.url)
		apiCalls.push(`${url.pathname}${url.search}`)
		if (url.pathname === '/api/forum/meta') {
			// The fixture fills no slot: a page-only extension is enabled by `extensions` alone.
			return Promise.resolve(
				Response.json({
					uiSlots: [],
					extensions: running,
					viewer: { user: { id: 'u1', handle: 'ann', displayName: 'Ann' } },
				}),
			)
		}
		if (url.pathname === '/api/forum/fixture/message') {
			const id = url.searchParams.get('id') ?? ''
			return Promise.resolve(
				id === 'missing'
					? Response.json({ error: { code: 'not_found', message: 'missing' } }, { status: 404 })
					: Response.json({ body: `hello ${id}` }),
			)
		}
		if (url.pathname === '/api/forum/fixture/rows') {
			const order = url.searchParams.get('order')
			return Promise.resolve(Response.json({ rows: order === 'new' ? ['b', 'a'] : ['a', 'b'] }))
		}
		return Promise.resolve(
			Response.json({ error: { code: 'not_found', message: 'missing' } }, { status: 404 }),
		)
	})
}

beforeAll(async () => {
	await loadWebPlugins()
	registerWebPlugin(FIXTURE_EXT_ID, fixtureWebPlugin)
})

beforeEach(() => {
	running = [FIXTURE_EXT_ID]
	apiCalls.length = 0
	installFakeApi()
})

function entryToRoute(entry: RouteConfigEntry): RouteObject {
	const base = { id: entry.id ?? entry.file.replace(/\.tsx?$/, ''), path: entry.path }
	const children = entry.children?.map(entryToRoute)
	return entry.index === true
		? { ...base, index: true }
		: children === undefined || children.length === 0
			? base
			: { ...base, children }
}

/** The route ids the real `routes.ts` matches `pathname` with, outermost first. */
function matchedIds(pathname: string): string[] {
	const entries = Array.isArray(coreRoutes) ? coreRoutes : []
	const matches = matchRoutes(entries.map(entryToRoute), pathname) ?? []
	return matches.map((match) => match.route.id ?? '')
}

function run(pathname: string, params: Readonly<Record<string, string>> = {}) {
	return loadPluginPage(
		new Request(new URL(pathname, ORIGIN)),
		new URL(pathname, ORIGIN),
		params.id !== undefined,
	)
}

/** The status of what a loader threw: a `Response`, or the `data()` that `orThrow` throws. */
function statusOf(error: unknown): number | undefined {
	if (error instanceof Response) return error.status
	const init: unknown =
		typeof error === 'object' && error !== null ? Reflect.get(error, 'init') : null
	const status: unknown =
		typeof init === 'object' && init !== null ? Reflect.get(init, 'status') : null
	return typeof status === 'number' ? status : undefined
}

async function failureOf(work: Promise<unknown>): Promise<unknown> {
	try {
		await work
	} catch (error) {
		return error
	}
	throw new Error('expected the loader to throw')
}

describe('plugin page routes & dispatch', () => {
	it('mounts plugin pages and details inside stage, letting core routes win and falling back to not-found', () => {
		expect(matchedIds('/fixture-list')).toEqual(['routes/forum-stage', 'routes/plugin-page-1'])
		expect(matchedIds('/fixture-list/t/5')).toEqual([
			'routes/forum-stage',
			'routes/plugin-page-1',
			'routes/plugin-page-1-thread',
		])
		expect(matchedIds('/fixture-group/news')).toEqual([
			'routes/forum-stage',
			'routes/plugin-page-2',
		])
		expect(matchedIds('/fixture-group/news/t/9')).toEqual([
			'routes/forum-stage',
			'routes/plugin-page-2',
			'routes/plugin-page-2-thread',
		])
		expect(matchedIds('/fixture-inbox')).toEqual(['routes/forum-stage', 'routes/plugin-page-1'])
		expect(matchedIds('/fixture-inbox/5')).toEqual(['routes/forum-stage', 'routes/plugin-page-2'])
		expect(matchedIds('/fixture-inbox/5/t/1')).toEqual([
			'routes/forum-stage',
			'routes/plugin-page-2',
			'routes/plugin-page-2-thread',
		])
		expect(matchedIds('/')).toEqual(['routes/forum-stage', 'routes/home'])
		expect(matchedIds('/search')).toEqual(['routes/forum-stage', 'routes/search'])
		expect(matchedIds('/search/t/5')).toEqual([
			'routes/forum-stage',
			'routes/search',
			'routes/search-thread',
		])
		expect(matchedIds('/c/general/t/1')).toEqual([
			'routes/forum-stage',
			'routes/category',
			'routes/thread',
		])
		expect(matchedIds('/admin/site')).toEqual([
			'routes/forum-stage',
			'routes/admin',
			'routes/admin-site',
		])
		expect(matchedIds('/admin/market/p/hello')).toEqual([
			'routes/forum-stage',
			'routes/admin',
			'routes/admin-market-plugin',
		])
		expect(matchedIds('/a/b/c/d/e/f')).toEqual(['routes/not-found'])
	})

	it('dispatches direct pages, list details, sub-page details, and running-extension checks', () => {
		const specs = webPluginSpecs()
		const direct = resolvePluginPage('/fixture-list', null, specs)
		expect(direct?.pluginId).toBe(FIXTURE_EXT_ID)
		expect(direct?.detailThreadId).toBeNull()
		expect(direct?.listPath).toBe('/fixture-list')
		const detail = resolvePluginPage('/fixture-list/t/12', null, specs)
		expect(detail?.detailThreadId).toBe('12')
		expect(detail?.listPath).toBe('/fixture-list')
		expect(resolvePluginPage('/fixture-group/news', null, specs)?.params).toEqual({ name: 'news' })
		expect(resolvePluginPage('/fixture-about/t/12', null, specs)).toBeNull()
		expect(resolvePluginPage('/fixture-nothing', null, specs)).toBeNull()

		const open = resolvePluginPage('/fixture-inbox/5', null, specs)
		expect(open?.page.path).toBe('/fixture-inbox')
		expect(open?.pagePath).toBe('/fixture-inbox')
		expect(open?.params).toEqual({})
		expect(open?.detail?.params).toEqual({ id: '5' })
		expect(open?.detailThreadId).toBeNull()
		expect(resolvePluginPage('/fixture-inbox', null, specs)?.detail).toBeNull()
		expect(resolvePluginPage('/fixture-inbox/5/', null, specs)?.detail?.params).toEqual({ id: '5' })
		const own = resolvePluginPage('/fixture-inbox/pinned', null, specs)
		expect(own?.page.path).toBe('/fixture-inbox/pinned')
		expect(own?.detail).toBeNull()
		expect(resolvePluginPage('/fixture-inbox/5/6', null, specs)).toBeNull()
		expect(resolvePluginPage('/fixture-feed/5', null, specs)).toBeNull()
		expect(resolvePluginPage('/fixture-inbox/t/5', null, specs)).toBeNull()

		expect(resolvePluginPage('/fixture-list', new Set([FIXTURE_EXT_ID]))).not.toBeNull()
		expect(resolvePluginPage('/fixture-list', new Set(['forum-tags']))).toBeNull()
		expect(resolvePluginPage('/fixture-list', new Set())).toBeNull()
	})
})

/** Loads `/fixture-i18n` as a visitor whose browser asks for `acceptLanguage`. */
function visit(acceptLanguage?: string) {
	return loadPluginPage(
		new Request(new URL('/fixture-i18n', ORIGIN), {
			headers: acceptLanguage === undefined ? {} : { 'accept-language': acceptLanguage },
		}),
		new URL('/fixture-i18n', ORIGIN),
		false,
	)
}

describe('plugin page loader', () => {
	it('loads list, named-list, ?cpage detail, loaderless page, and combined page+detail loaders', async () => {
		const list = await run('/fixture-list?order=new&cpage=3', {})
		expect(list).toMatchObject({
			extId: FIXTURE_EXT_ID,
			path: '/fixture-list',
			listPath: '/fixture-list',
			data: { rows: ['b', 'a'], order: 'new', page: 3 },
			title: 'Fixture list',
		})
		expect(list.stage).toEqual({
			layer: 'list',
			nav: true,
			carry: ['order'],
			backLabel: { id: 'Back to fixture', message: 'Back to fixture' },
		})
		expect(apiCalls).toContain('/api/forum/fixture/rows?order=new')

		const withDetail = await run('/fixture-list/t/7?order=new&cpage=2', { id: '7' })
		expect(withDetail.listPath).toBe('/fixture-list')
		expect(withDetail.data).toMatchObject({ order: 'new', page: 2 })

		const named = await run('/fixture-group/news', { p1: 'fixture-group', p2: 'news' })
		expect(named.params).toEqual({ name: 'news' })
		expect(named.title).toBe('news')
		expect(named.stage).toMatchObject({ layer: 'list', carry: [] })

		const about = await run('/fixture-about', {})
		expect(about.data).toBeUndefined()
		expect(about.stage).toEqual({ layer: 'page', nav: true, wide: true, aside: false })

		const combined = await run('/fixture-inbox/5', {})
		expect(combined).toMatchObject({
			extId: FIXTURE_EXT_ID,
			path: '/fixture-inbox',
			listPath: '/fixture-inbox',
			params: { id: '5' },
			data: { rows: ['a', 'b'], viewer: 'ann' },
			detail: { path: ':id', data: { body: 'hello 5' } },
			title: 'Message 5',
		})
		expect(apiCalls).toContain('/api/forum/fixture/rows')
		expect(apiCalls).toContain('/api/forum/fixture/message?id=5')
		const own = await run('/fixture-inbox', {})
		expect(own.detail).toBeNull()
		expect(own.params).toEqual({})
		expect(own.title).toBe('Fixture inbox')
		expect((await run('/fixture-inbox/a%20b', {})).params).toEqual({ id: 'a b' })
	})

	it('passes meta/i18n to loaders and translates msg descriptor titles', async () => {
		registerWebPlugin('fixture-i18n', {
			pages: [
				{
					path: '/fixture-i18n',
					list: true,
					backLabel: msg`返回列表`,
					loader: () => ({ data: null, title: msg`返回列表` }),
					component: () => null,
				},
			],
		})
		running = [FIXTURE_EXT_ID, 'fixture-i18n']
		expect((await visit('en-US,en;q=0.9')).title).toBe('Back to list')
		expect((await visit()).title).toBe('返回列表')
		expect((await run('/fixture-list', {})).title).toBe('Fixture list')
		const { stage } = await visit()
		expect(stage).toMatchObject({ layer: 'list', backLabel: { message: '返回列表' } })
		if (stage.layer !== 'list') throw new Error('expected a list stage')
		expect(createI18n('en', await loadMessages('en'))._(stage.backLabel)).toBe('Back to list')

		registerWebPlugin('fixture-language', {
			pages: [
				{
					path: '/fixture-language',
					loader: ({ i18n, meta }) => ({
						data: { locale: i18n.locale, roles: meta.viewer.roles },
						title: i18n.locale,
					}),
					component: () => null,
				},
			],
		})
		running = ['fixture-language']
		const language = await run('/fixture-language', {})
		expect(language.title).toMatch(/^[a-z]{2}/)
		expect(language.data).toMatchObject({ locale: language.title })
	})

	it('returns 404/API error responses for missing details, stopped extensions, and bad URLs', async () => {
		expect(statusOf(await failureOf(run('/fixture-inbox/missing', {})))).toBe(404)
		expect(statusOf(await failureOf(run('/fixture-inbox/5/t/1', { id: '1' })))).toBe(404)
		expect(statusOf(await failureOf(run('/fixture-feed/5', {})))).toBe(404)
		expect(statusOf(await failureOf(run('/fixture-nothing', {})))).toBe(404)
		expect(statusOf(await failureOf(run('/fixture-about/t/5', { id: '5' })))).toBe(404)
		running = []
		expect(statusOf(await failureOf(run('/fixture-inbox/5', {})))).toBe(404)
		expect(statusOf(await failureOf(run('/fixture-inbox', {})))).toBe(404)
		expect(statusOf(await failureOf(run('/fixture-list', {})))).toBe(404)

		registerWebPlugin('fixture-failing', {
			pages: [
				{
					path: '/fixture-fails',
					loader: async ({ api }) => ({ data: api.orThrow(await api.call('/fixture/missing')) }),
					component: () => null,
				},
			],
		})
		running = ['fixture-failing']
		expect(statusOf(await failureOf(run('/fixture-fails', {})))).toBe(404)
	})
})

function args(from: string, to: string) {
	return {
		currentUrl: new URL(from, ORIGIN),
		nextUrl: new URL(to, ORIGIN),
		currentParams: {},
		nextParams: {},
		defaultShouldRevalidate: true,
	}
}

describe('plugin page stage', () => {
	const detail = {
		id: 'routes/thread',
		pathname: '/fixture-list/t/5',
		handle: defineStage({ layer: 'detail' }),
	}

	it('resolves list, page, and sub-page-detail stages consistently', async () => {
		const listData = await run('/fixture-list?order=new', {})
		expect(
			resolveStage(
				[
					{
						id: 'routes/plugin-page-1',
						pathname: '/fixture-list',
						handle: pluginPageHandle,
						loaderData: listData,
					},
					{ ...detail },
				],
				new URL('/fixture-list/t/5?order=new', ORIGIN),
			),
		).toMatchObject({
			depth: 2,
			nav: true,
			split: true,
			listPath: '/fixture-list',
			listHref: '/fixture-list?order=new',
			backLabel: { message: 'Back to fixture' },
		})

		const aboutData = await run('/fixture-about', {})
		expect(
			resolveStage(
				[
					{
						id: 'routes/plugin-page-1',
						pathname: '/fixture-about',
						handle: pluginPageHandle,
						loaderData: aboutData,
					},
				],
				new URL('/fixture-about', ORIGIN),
			),
		).toMatchObject({ depth: 0, nav: true, wide: true, split: true, listPath: null })

		const closed = await run('/fixture-inbox', {})
		const open = await run('/fixture-inbox/5', {})
		expect(open.stage).toEqual(closed.stage)
		expect(open.stage).toEqual({ layer: 'page', nav: true, wide: true, aside: false })
		for (const [loaderData, pathname] of [
			[closed, '/fixture-inbox'],
			[open, '/fixture-inbox/5'],
		] as const) {
			expect(
				resolveStage(
					[{ id: 'routes/plugin-page', pathname, handle: pluginPageHandle, loaderData }],
					new URL(pathname, ORIGIN),
				),
			).toMatchObject({
				depth: 0,
				nav: true,
				wide: true,
				split: true,
				listPath: null,
				detailKey: null,
			})
		}
	})

	it('revalidates plain pages, carried params, and /new routes while preserving stable lists', () => {
		expect(pluginPageShouldRevalidate(args('/fixture-inbox', '/fixture-inbox/5'))).toBe(true)
		expect(pluginPageShouldRevalidate(args('/fixture-inbox/5', '/fixture-inbox/6'))).toBe(true)
		expect(pluginPageShouldRevalidate(args('/fixture-inbox/5', '/fixture-inbox'))).toBe(true)
		expect(pluginPageShouldRevalidate(args('/fixture-list', '/fixture-list/t/5'))).toBe(false)
		expect(
			pluginPageShouldRevalidate(
				args('/fixture-list/t/5?order=new', '/fixture-list/t/6?order=new'),
			),
		).toBe(false)
		expect(
			pluginPageShouldRevalidate(args('/fixture-list/t/5', '/fixture-list/t/5?order=new')),
		).toBe(true)
		expect(pluginPageShouldRevalidate(args('/fixture-list', '/fixture-group/news'))).toBe(true)
		expect(pluginPageShouldRevalidate(args('/fixture-about', '/fixture-about?x=1'))).toBe(true)

		registerWebPlugin('fixture-new-route', {
			pages: [
				{
					path: '/fixture-collections',
					list: true,
					loader: () => ({ data: null }),
					component: () => null,
				},
				{
					path: '/fixture-collections/new',
					list: true,
					loader: () => ({ data: null }),
					component: () => null,
				},
			],
		})
		expect(
			pluginPageShouldRevalidate(args('/fixture-collections', '/fixture-collections/new')),
		).toBe(true)
		expect(
			pluginPageShouldRevalidate(
				args('/fixture-collections/new?page=1', '/fixture-collections/new?page=2'),
			),
		).toBe(true)
	})
})

function Page() {
	return (
		<PluginPage loaderData={useLoaderData<ComponentProps<typeof PluginPage>['loaderData']>()} />
	)
}

const routeLoader = ({ request, params }: { request: Request; params: { id?: string } }) =>
	loadPluginPage(request, new URL(request.url), params.id !== undefined)

describe('plugin page component', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	async function render(pathname: string) {
		const router = createMemoryRouter(
			[
				{
					path: '/:p1',
					id: 'routes/plugin-page-1',
					handle: pluginPageHandle,
					loader: routeLoader,
					Component: Page,
					children: [
						{
							path: 't/:id',
							id: 'routes/plugin-page-1-thread',
							handle: defineStage({ layer: 'detail' }),
							Component: () => <p data-fixture="detail">thread</p>,
						},
					],
				},
				// The same module at the next depth, as routes.ts mounts it.
				{
					path: '/:p1/:p2',
					id: 'routes/plugin-page-2',
					handle: pluginPageHandle,
					loader: routeLoader,
					Component: Page,
				},
			],
			{ initialEntries: [pathname] },
		)
		const root = createRoot(container)
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<RouterProvider router={router} />
				</I18nProvider>,
			)
		})
		return { router, root }
	}

	it('renders list panes and keeps them mounted when opening thread details', async () => {
		const { router, root } = await render('/fixture-list?order=new')
		expect(container.querySelector('[data-fixture="list"]')?.textContent).toContain('rows:b,a')
		expect(container.querySelector('[data-order="new"]')).not.toBeNull()
		expect(container.querySelector('[data-detail-open="false"]')).not.toBeNull()
		expect(container.querySelector('[data-fixture="detail"]')).toBeNull()
		const list = container.querySelector('[data-list-pane]')
		expect(list).not.toBeNull()
		await act(async () => {
			await router.navigate('/fixture-list/t/5')
		})
		expect(container.querySelector('[data-fixture="detail"]')).not.toBeNull()
		expect(container.querySelector('[data-list-pane]')).toBe(list)
		expect(container.querySelector('[data-detail-open="true"]')).not.toBeNull()
		await act(async () => root.unmount())
	})

	it('draws a page detail inside the page, which keeps its pane while details change', async () => {
		const { router, root } = await render('/fixture-inbox')
		const pane = container.querySelector('[data-inbox-pane]')
		expect(pane).not.toBeNull()
		expect(container.querySelector('[data-detail-open="false"]')).not.toBeNull()
		expect(container.querySelector('[data-fixture="inbox-detail"]')).toBeNull()
		expect(container.querySelector('[data-viewer="ann"]')).not.toBeNull()

		await act(async () => {
			await router.navigate('/fixture-inbox/5')
		})
		const detail = container.querySelector('[data-fixture="inbox-detail"]')
		expect(detail?.textContent).toBe('hello 5')
		expect(detail?.getAttribute('data-id')).toBe('5')
		// What the page handed `renderDetail` reaches the detail, like an outlet context.
		expect(detail?.getAttribute('data-context')).toBe('ctx')
		expect(container.querySelector('[data-detail-open="true"]')).not.toBeNull()
		expect(container.querySelector('[data-open-id="5"]')).not.toBeNull()
		// The route changed (depth 1 to depth 2) and the page's own DOM still stands.
		expect(container.querySelector('[data-inbox-pane]')).toBe(pane)

		await act(async () => {
			await router.navigate('/fixture-inbox/6')
		})
		expect(container.querySelector('[data-fixture="inbox-detail"]')?.textContent).toBe('hello 6')
		expect(container.querySelector('[data-inbox-pane]')).toBe(pane)

		await act(async () => {
			await router.navigate('/fixture-inbox')
		})
		expect(container.querySelector('[data-fixture="inbox-detail"]')).toBeNull()
		expect(container.querySelector('[data-detail-open="false"]')).not.toBeNull()
		expect(container.querySelector('[data-inbox-pane]')).toBe(pane)
		await act(async () => root.unmount())
	})

	it('isolates crashing details/pages and renders a fallback when client plugin spec is missing', async () => {
		const quiet = console.error
		console.error = () => undefined
		const inbox = await render('/fixture-inbox')
		await act(async () => {
			await inbox.router.navigate('/fixture-inbox/boom')
		})
		expect(container.querySelector('[data-plugin-error="fixture-pages"]')).not.toBeNull()
		expect(container.querySelector('[data-inbox-pane]')).not.toBeNull()
		await act(async () => {
			await inbox.router.navigate('/fixture-inbox/7')
		})
		expect(container.querySelector('[data-plugin-error]')).toBeNull()
		expect(container.querySelector('[data-fixture="inbox-detail"]')?.textContent).toBe('hello 7')
		await act(async () => inbox.root.unmount())

		const broken = await render('/fixture-broken')
		console.error = quiet
		expect(container.querySelector('[data-plugin-error="fixture-pages"]')).not.toBeNull()
		await act(async () => broken.root.unmount())

		const router = createMemoryRouter(
			[
				{
					path: '/missing-spec',
					loader: () => ({
						extId: 'never-registered-plugin',
						path: '/missing-spec',
						listPath: '/missing-spec',
						params: {},
						data: undefined,
						detail: null,
						title: 'Missing',
						description: undefined,
						stage: { layer: 'page' as const, nav: false, wide: false },
					}),
					Component: Page,
				},
			],
			{ initialEntries: ['/missing-spec'] },
		)
		const root = createRoot(container)
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<RouterProvider router={router} />
				</I18nProvider>,
			)
		})
		expect(
			container.querySelector('[data-plugin-missing="never-registered-plugin"]'),
		).not.toBeNull()
		await act(async () => root.unmount())
	})
})

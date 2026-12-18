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
			return Promise.resolve(Response.json({ uiSlots: [], extensions: running }))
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

describe('plugin page routes', () => {
	it('mounts a page route and its t/:id detail inside the stage layout', () => {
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
	})

	it('lets every core route win over a plugin page', () => {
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
	})

	it('sends URLs no route claims to the not-found page', () => {
		expect(matchedIds('/a/b/c/d/e/f')).toEqual(['routes/not-found'])
	})
})

describe('plugin page dispatch', () => {
	it('matches a page directly and a list page with its t/:id detail', () => {
		const specs = webPluginSpecs()
		const direct = resolvePluginPage('/fixture-list', null, specs)
		expect(direct?.pluginId).toBe(FIXTURE_EXT_ID)
		expect(direct?.detailThreadId).toBeNull()
		expect(direct?.listPath).toBe('/fixture-list')
		const detail = resolvePluginPage('/fixture-list/t/12', null, specs)
		expect(detail?.detailThreadId).toBe('12')
		expect(detail?.listPath).toBe('/fixture-list')
		expect(resolvePluginPage('/fixture-group/news', null, specs)?.params).toEqual({ name: 'news' })
		// Only a list page opens details.
		expect(resolvePluginPage('/fixture-about/t/12', null, specs)).toBeNull()
		expect(resolvePluginPage('/fixture-nothing', null, specs)).toBeNull()
	})

	it('serves only extensions /meta lists', () => {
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
	it('hands the page its data, title and stage spec from the spec fields', async () => {
		const result = await run('/fixture-list?order=new&cpage=3', {})
		expect(result).toMatchObject({
			extId: FIXTURE_EXT_ID,
			path: '/fixture-list',
			listPath: '/fixture-list',
			data: { rows: ['b', 'a'], order: 'new', page: 3 },
			title: 'Fixture list',
		})
		expect(result.stage).toEqual({
			layer: 'list',
			nav: true,
			carry: ['order'],
			backLabel: { id: 'Back to fixture', message: 'Back to fixture' },
		})
		// The loader read forum data through the host's in-process API.
		expect(apiCalls).toContain('/api/forum/fixture/rows?order=new')
	})

	it('resolves the list under an open detail, with the page from ?cpage', async () => {
		const result = await run('/fixture-list/t/7?order=new&cpage=2', { id: '7' })
		expect(result.listPath).toBe('/fixture-list')
		expect(result.data).toMatchObject({ order: 'new', page: 2 })
	})

	it('passes the page pattern params, and reads a page of a named list', async () => {
		const result = await run('/fixture-group/news', { p1: 'fixture-group', p2: 'news' })
		expect(result.params).toEqual({ name: 'news' })
		expect(result.title).toBe('news')
		expect(result.stage).toMatchObject({ layer: 'list', carry: [] })
	})

	it('translates a msg descriptor title with the request language, and keeps plain strings', async () => {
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
		// A plain string title is passed through untouched.
		expect((await run('/fixture-list', {})).title).toBe('Fixture list')
		// The back label of the stage stays a descriptor, translated by the bar when it renders.
		const { stage } = await visit()
		expect(stage).toMatchObject({ layer: 'list', backLabel: { message: '返回列表' } })
		if (stage.layer !== 'list') throw new Error('expected a list stage')
		expect(createI18n('en', await loadMessages('en'))._(stage.backLabel)).toBe('Back to list')
	})

	it('a page without a loader still dispatches, as a plain page', async () => {
		const result = await run('/fixture-about', {})
		expect(result.data).toBeUndefined()
		expect(result.stage).toEqual({ layer: 'page', nav: true, wide: true })
	})

	it('answers 404 for a stopped extension, an unknown URL and a detail of a plain page', async () => {
		running = []
		expect(statusOf(await failureOf(run('/fixture-list', {})))).toBe(404)
		running = [FIXTURE_EXT_ID]
		expect(statusOf(await failureOf(run('/fixture-nothing', {})))).toBe(404)
		expect(statusOf(await failureOf(run('/fixture-about/t/5', { id: '5' })))).toBe(404)
	})

	it('shows the API failure of a loader as an error response with the same status', async () => {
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

	it('derives the list layer, nav, carry and back label from the loader data', async () => {
		const loaderData = await run('/fixture-list?order=new', {})
		const stage = resolveStage(
			[
				{
					id: 'routes/plugin-page-1',
					pathname: '/fixture-list',
					handle: pluginPageHandle,
					loaderData,
				},
				{ ...detail },
			],
			new URL('/fixture-list/t/5?order=new', ORIGIN),
		)
		expect(stage).toMatchObject({
			depth: 2,
			nav: true,
			split: true,
			listPath: '/fixture-list',
			listHref: '/fixture-list?order=new',
			backLabel: { message: 'Back to fixture' },
		})
	})

	it('a plain page is the page layer with the nav the spec asks for', async () => {
		const loaderData = await run('/fixture-about', {})
		const stage = resolveStage(
			[
				{
					id: 'routes/plugin-page-1',
					pathname: '/fixture-about',
					handle: pluginPageHandle,
					loaderData,
				},
			],
			new URL('/fixture-about', ORIGIN),
		)
		expect(stage).toMatchObject({ depth: 0, nav: true, wide: true, split: true, listPath: null })
	})

	it('keeps the list when only details change, and reloads for a carried parameter', () => {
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
		// A page that is not a list reloads on any change.
		expect(pluginPageShouldRevalidate(args('/fixture-about', '/fixture-about?x=1'))).toBe(true)
	})
})

function Page() {
	return (
		<PluginPage loaderData={useLoaderData<ComponentProps<typeof PluginPage>['loaderData']>()} />
	)
}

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
					loader: ({ request, params }) =>
						loadPluginPage(request, new URL(request.url), params.id !== undefined),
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

	it('renders the loaded data in the page, and the thread beside it once opened', async () => {
		const { root } = await render('/fixture-list?order=new')
		expect(container.querySelector('[data-fixture="list"]')?.textContent).toContain('rows:b,a')
		expect(container.querySelector('[data-order="new"]')).not.toBeNull()
		expect(container.querySelector('[data-detail-open="false"]')).not.toBeNull()
		expect(container.querySelector('[data-fixture="detail"]')).toBeNull()
		await act(async () => root.unmount())
	})

	it('keeps the list pane and opens the thread beside it', async () => {
		const { router, root } = await render('/fixture-list')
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

	it('contains a crashing plugin page in its error boundary', async () => {
		const quiet = console.error
		console.error = () => undefined
		const { root } = await render('/fixture-broken')
		console.error = quiet
		expect(container.querySelector('[data-plugin-error="fixture-pages"]')).not.toBeNull()
		await act(async () => root.unmount())
	})
})

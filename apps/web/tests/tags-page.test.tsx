// The topic page now served from `@pluxum/posts/web`: the route table, the loader against the
// host's in-process API, the stage it declares, and the page drawn through the host bridge.
import { I18nProvider } from '@lingui/react'
import type { RouteConfigEntry } from '@react-router/dev/routes'
import type { RecentThreadDto } from '@pluxum/domain'
import { WebHostProvider } from '@pluxum/sdk/web'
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

import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { createI18n } from '../app/lib/i18n'
import { loadPluginPage } from '../app/lib/plugin-pages.server'
import { defineStage, resolveStage } from '../app/lib/stage'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'
import coreRoutes from '../app/routes'
import PluginPage, {
	handle as pluginPageHandle,
	shouldRevalidate as pluginPageShouldRevalidate,
} from '../app/routes/plugin-page'

const ORIGIN = 'http://localhost'

let running: string[] = []
const apiCalls: string[] = []

function thread(id: number): RecentThreadDto {
	return {
		id: `thread-${id}`,
		number: id,
		slug: '',
		ref: String(id),
		categoryId: 'cat-1',
		kind: 'topic',
		title: `Thread ${id}`,
		author: {
			id: 'u1',
			handle: 'ann',
			displayName: 'Ann',
		},
		createdAt: '2026-12-01T00:00:00.000Z',
		lastPostAt: '2026-12-02T00:00:00.000Z',
		replyCount: 2,
		pinned: false,
		locked: false,
		ext: {},
		category: { id: 'cat-1', slug: 'general', name: 'General' },
	}
}

function installFakeApi() {
	setInProcessApiFetch((request) => {
		const url = new URL(request.url)
		apiCalls.push(`${url.pathname}${url.search}`)
		if (url.pathname === '/api/forum/meta') {
			return Promise.resolve(
				Response.json({
					uiSlots: running.map((extId) => ({ slot: 'home.sidebar', extId })),
					extensions: running,
				}),
			)
		}
		if (url.pathname === '/api/forum/ext/forum-tags/threads') {
			const name = url.searchParams.get('name') ?? ''
			if (name === 'missing') {
				return Promise.resolve(
					Response.json({ error: { code: 'not_found', message: 'missing' } }, { status: 404 }),
				)
			}
			const page = Number(url.searchParams.get('page') ?? '1')
			return Promise.resolve(
				Response.json({
					tag: { name, threads: 41 },
					items: [thread(11), thread(12)],
					page,
					pageSize: 20,
					total: 41,
				}),
			)
		}
		return Promise.resolve(
			Response.json({ error: { code: 'not_found', message: 'missing' } }, { status: 404 }),
		)
	})
}

beforeAll(loadWebPlugins)

beforeEach(() => {
	running = ['forum-tags']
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

function matchedIds(pathname: string): string[] {
	const entries = Array.isArray(coreRoutes) ? coreRoutes : []
	const matches = matchRoutes(entries.map(entryToRoute), pathname) ?? []
	return matches.map((match) => match.route.id ?? '')
}

function run(pathname: string, detailId?: string) {
	return loadPluginPage(
		new Request(new URL(pathname, ORIGIN)),
		new URL(pathname, ORIGIN),
		detailId !== undefined,
	)
}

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

const ARGS = (from: string, to: string) => ({
	currentUrl: new URL(from, ORIGIN),
	nextUrl: new URL(to, ORIGIN),
	currentParams: {},
	nextParams: {},
	defaultShouldRevalidate: true,
})

describe('tags web entry, loader & stage', () => {
	it('registers /tags/:name, resolves stage, and preserves ?order during revalidation', async () => {
		const spec = webPluginSpec('forum-tags')
		expect(typeof spec?.slots?.['home.sidebar']).toBe('function')
		expect(spec?.pages).toHaveLength(1)
		expect(spec?.pages?.[0]).toMatchObject({
			path: '/tags/:name',
			list: true,
			nav: true,
			carry: ['order'],
		})
		expect(matchedIds('/tags/a')).toEqual(['routes/forum-stage', 'routes/plugin-page-2'])
		expect(matchedIds('/tags/a/t/5')).toEqual([
			'routes/forum-stage',
			'routes/plugin-page-2',
			'routes/plugin-page-2-thread',
		])
		expect(pluginPageShouldRevalidate(ARGS('/tags/a', '/tags/a/t/5'))).toBe(false)
		expect(pluginPageShouldRevalidate(ARGS('/tags/a/t/5?order=new', '/tags/a/t/6?order=new'))).toBe(
			false,
		)
		expect(pluginPageShouldRevalidate(ARGS('/tags/a/t/5', '/tags/a/t/5?order=new'))).toBe(true)
		expect(pluginPageShouldRevalidate(ARGS('/tags/a', '/tags/b'))).toBe(true)

		const loaderData = await run('/tags/a?order=new')
		expect(
			resolveStage(
				[
					{
						id: 'routes/plugin-page-2',
						pathname: '/tags/a',
						handle: pluginPageHandle,
						loaderData,
					},
					{
						id: 'routes/thread',
						pathname: '/tags/a/t/5',
						handle: defineStage({ layer: 'detail' }),
					},
				],
				new URL('/tags/a/t/5?order=new', ORIGIN),
			),
		).toMatchObject({
			depth: 2,
			nav: true,
			split: true,
			listPath: '/tags/a',
			listHref: '/tags/a?order=new',
		})
	})

	it('loads encoded tag names, ?order, ?cpage, and returns 404 when missing or stopped', async () => {
		const encoded = await run('/tags/%E4%BD%A0%E5%A5%BD')
		expect(encoded).toMatchObject({
			extId: 'forum-tags',
			path: '/tags/:name',
			listPath: '/tags/%E4%BD%A0%E5%A5%BD',
			title: '#你好#',
			data: { tag: { name: '你好', threads: 41 }, page: 1, order: 'active' },
			stage: { layer: 'list', nav: true, carry: ['order'] },
		})
		expect(apiCalls).toContain(
			`/api/forum/ext/forum-tags/threads?name=${encodeURIComponent('你好')}`,
		)

		await run('/tags/news?order=new&page=3')
		expect(apiCalls).toContain('/api/forum/ext/forum-tags/threads?name=news&order=new&page=3')

		const paged = await run('/tags/news/t/12?order=new&cpage=2&page=9', '12')
		expect(paged.listPath).toBe('/tags/news')
		expect(paged.data).toMatchObject({ order: 'new', page: 2 })
		expect(apiCalls).toContain('/api/forum/ext/forum-tags/threads?name=news&order=new&page=2')

		expect(statusOf(await failureOf(run('/tags/missing')))).toBe(404)
		running = []
		expect(statusOf(await failureOf(run('/tags/news')))).toBe(404)
		expect(statusOf(await failureOf(run('/tags/news/t/5', '5')))).toBe(404)
	})
})

function Page() {
	return (
		<PluginPage loaderData={useLoaderData<ComponentProps<typeof PluginPage>['loaderData']>()} />
	)
}

describe('tags page component', () => {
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
					path: '/:p1/:p2',
					id: 'routes/plugin-page-2',
					handle: pluginPageHandle,
					loader: ({ request, params }) =>
						loadPluginPage(request, new URL(request.url), params.id !== undefined),
					Component: Page,
					children: [
						{
							path: 't/:id',
							id: 'routes/plugin-page-2-thread',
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
					<WebHostProvider bridge={webHostBridge}>
						<RouterProvider router={router} />
					</WebHostProvider>
				</I18nProvider>,
			)
		})
		return { router, root }
	}

	const hrefs = () =>
		[...container.querySelectorAll('a')].map((link) => link.getAttribute('href') ?? '')

	it('lists tag threads with sorting and keeps ?order=new when opening detail beside list', async () => {
		const defaultView = await render('/tags/news')
		expect(container.textContent).toContain('news')
		expect(container.textContent).toContain('41 帖')
		expect(container.textContent).toContain('Thread 11')
		expect(container.textContent).toContain('Thread 12')
		expect(hrefs()).toContain('/tags/news?order=new')
		expect(hrefs()).toContain('/tags/news/t/11')
		expect(container.querySelector('[aria-current="page"]')?.textContent).toBe('最近回复')
		await act(async () => defaultView.root.unmount())

		const { router, root } = await render('/tags/news?order=new')
		expect(container.querySelector('[aria-current="page"]')?.textContent).toBe('新发布')
		expect(hrefs()).toContain('/tags/news/t/11?order=new')
		expect(hrefs()).toContain('/tags/news/t/12?order=new')

		const list = container.querySelector('[data-list-pane]')
		expect(list).not.toBeNull()
		await act(async () => {
			await router.navigate('/tags/news/t/11?order=new')
		})
		expect(container.querySelector('[data-fixture="detail"]')).not.toBeNull()
		expect(container.querySelector('[data-list-pane]')).toBe(list)
		const active = [...container.querySelectorAll('[data-list-pane] [aria-current="page"]')]
		expect(active.map((link) => link.getAttribute('href'))).toContain('/tags/news/t/11?order=new')
		await act(async () => root.unmount())
	})
})

// The collection page now served from `@pluxum/collections/web`: the route table, the loader against
// the host's in-process API, and the page drawn through the host bridge, with its owner actions.
import { I18nProvider } from '@lingui/react'
import type { RouteConfigEntry } from '@react-router/dev/routes'
import type { RecentThreadDto, UserDto } from '@pluxum/domain'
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
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { createI18n } from '../app/lib/i18n'
import { loadPluginPage } from '../app/lib/plugin-pages.server'
import { defineStage } from '../app/lib/stage'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'
import coreRoutes from '../app/routes'
import PluginPage, {
	handle as pluginPageHandle,
	meta as pluginPageMeta,
	shouldRevalidate as pluginPageShouldRevalidate,
} from '../app/routes/plugin-page'

const ORIGIN = 'http://localhost'
const ann: UserDto = { id: 'u1', handle: 'ann', displayName: 'Ann' }

let running: string[] = []
let viewer: UserDto | null = ann
const apiCalls: string[] = []
const posts: Array<{ path: string; body: unknown }> = []

function thread(id: number): RecentThreadDto {
	return {
		id: `thread-${id}`,
		number: id,
		slug: '',
		ref: String(id),
		categoryId: 'cat-1',
		kind: 'topic',
		title: `Thread ${id}`,
		author: ann,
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
					uiSlots: running.map((extId) => ({ slot: 'post.actions', extId })),
					extensions: running,
					viewer: { user: viewer },
				}),
			)
		}
		if (url.pathname === '/api/forum/ext/forum-collections/get') {
			const id = url.searchParams.get('id') ?? ''
			if (id === 'missing') {
				return Promise.resolve(
					Response.json({ error: { code: 'not_found', message: 'missing' } }, { status: 404 }),
				)
			}
			const page = Number(url.searchParams.get('page') ?? '1')
			return Promise.resolve(
				Response.json({
					collection: {
						id,
						name: 'Reading list',
						description: 'Things worth a second look',
						public: true,
						items: 41,
						followers: 3,
						updatedAt: '2026-12-02T00:00:00.000Z',
						owner: ann,
						mine: id === 'own',
						followed: false,
					},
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
	running = ['forum-collections']
	viewer = ann
	apiCalls.length = 0
	posts.length = 0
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

describe('collections web entry', () => {
	it('serves /collections/:collectionId as a list page, beside its slots', () => {
		const spec = webPluginSpec('forum-collections')
		expect(typeof spec?.slots?.['post.actions']).toBe('function')
		expect(typeof spec?.slots?.['user.profile.tabs']).toBe('function')
		expect(spec?.pages).toHaveLength(1)
		expect(spec?.pages?.[0]).toMatchObject({
			path: '/collections/:collectionId',
			list: true,
			nav: true,
		})
	})

	it('is mounted through the plugin page routes, not a core route', () => {
		expect(matchedIds('/collections/abc')).toEqual(['routes/forum-stage', 'routes/plugin-page-2'])
		expect(matchedIds('/collections/abc/t/5')).toEqual([
			'routes/forum-stage',
			'routes/plugin-page-2',
			'routes/plugin-page-2-thread',
		])
	})
})

describe('collection page loader', () => {
	it('reads the first page of a collection, titled by its name', async () => {
		const result = await run('/collections/abc')
		expect(result).toMatchObject({
			extId: 'forum-collections',
			path: '/collections/:collectionId',
			listPath: '/collections/abc',
			title: 'Reading list',
			description: 'Things worth a second look',
			data: { collection: { id: 'abc', mine: false }, page: 1, total: 41 },
			stage: { layer: 'list', nav: true },
		})
		expect(apiCalls).toContain('/api/forum/ext/forum-collections/get?id=abc')
	})

	it('reads the list page from ?cpage while a thread is open beside it', async () => {
		const result = await run('/collections/abc/t/12?cpage=2&page=9', '12')
		expect(result.listPath).toBe('/collections/abc')
		expect(result.data).toMatchObject({ page: 2 })
		expect(apiCalls).toContain('/api/forum/ext/forum-collections/get?id=abc&page=2')
	})

	it('answers 404 for an unknown or private collection and while forum-collections is stopped', async () => {
		expect(statusOf(await failureOf(run('/collections/missing')))).toBe(404)
		running = []
		expect(statusOf(await failureOf(run('/collections/abc')))).toBe(404)
		expect(statusOf(await failureOf(run('/collections/abc/t/5', '5')))).toBe(404)
	})

	it('puts the collection name in the title and its description in the page meta', async () => {
		const loaderData = await run('/collections/abc')
		type MetaArgs = Parameters<typeof pluginPageMeta>[0]
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- meta reads only the page's loader data and the root match
		const args = { loaderData, matches: [{ loaderData: undefined }] } as unknown as MetaArgs
		const descriptors = pluginPageMeta(args)
		expect(descriptors).toContainEqual({
			name: 'description',
			content: 'Things worth a second look',
		})
		expect(JSON.stringify(descriptors)).toContain('Reading list')
	})
})

const ARGS = (from: string, to: string) => ({
	currentUrl: new URL(from, ORIGIN),
	nextUrl: new URL(to, ORIGIN),
	currentParams: {},
	nextParams: {},
	defaultShouldRevalidate: true,
})

describe('collection page stage', () => {
	it('keeps the list when only the thread beside it changes', () => {
		expect(pluginPageShouldRevalidate(ARGS('/collections/a', '/collections/a/t/5'))).toBe(false)
		expect(pluginPageShouldRevalidate(ARGS('/collections/a/t/5', '/collections/a/t/6'))).toBe(false)
		expect(pluginPageShouldRevalidate(ARGS('/collections/a', '/collections/b'))).toBe(true)
	})
})

function Page() {
	return (
		<PluginPage loaderData={useLoaderData<ComponentProps<typeof PluginPage>['loaderData']>()} />
	)
}

describe('collection page component', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
			posts.push({
				path: input,
				body:
					init?.body === undefined
						? null
						: JSON.parse(typeof init.body === 'string' ? init.body : 'null'),
			})
			return Promise.resolve(Response.json({ ok: true }))
		})
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		container.remove()
	})

	async function render(pathname: string) {
		const router = createMemoryRouter(
			[
				{
					// The root's meta carries the viewer, as in the app.
					id: 'root',
					path: '/',
					loader: () => ({ meta: { viewer: { user: viewer }, extensions: running, uiSlots: [] } }),
					children: [
						{
							path: ':p1/:p2',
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

	it('shows the collection, its owner and the threads beside the stage list', async () => {
		const { root } = await render('/collections/abc')
		expect(container.textContent).toContain('Reading list')
		expect(container.textContent).toContain('Things worth a second look')
		expect(container.textContent).toContain('41 个帖子')
		expect(container.textContent).toContain('3 人关注')
		expect(container.textContent).toContain('Thread 11')
		expect(hrefs()).toContain('/u/ann')
		expect(hrefs()).toContain('/collections/abc/t/11')
		// Not the owner: no menu and no remove buttons.
		expect(container.querySelector('[aria-label="从收藏夹移出"]')).toBeNull()
		await act(async () => root.unmount())
	})

	it('opens a thread beside the same list pane', async () => {
		const { router, root } = await render('/collections/abc')
		const list = container.querySelector('[data-list-pane]')
		expect(list).not.toBeNull()
		await act(async () => {
			await router.navigate('/collections/abc/t/11')
		})
		expect(container.querySelector('[data-fixture="detail"]')).not.toBeNull()
		expect(container.querySelector('[data-list-pane]')).toBe(list)
		await act(async () => root.unmount())
	})

	it('lets a signed-in member follow a collection that is not theirs', async () => {
		const { root } = await render('/collections/abc')
		const follow = container.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')
		expect(follow?.textContent).toContain('关注')
		await act(async () => {
			follow?.click()
		})
		expect(posts).toEqual([
			{ path: '/api/forum/ext/forum-collections/follow', body: { id: 'abc', on: true } },
		])
		await act(async () => root.unmount())
	})

	it('offers a visitor no follow button', async () => {
		viewer = null
		const { root } = await render('/collections/abc')
		expect(container.querySelector('button[aria-pressed]')).toBeNull()
		await act(async () => root.unmount())
	})

	it('lets the owner take a thread out, through the plugin action', async () => {
		const { root } = await render('/collections/own')
		const remove = container.querySelectorAll<HTMLButtonElement>('[aria-label="从收藏夹移出"]')
		expect(remove).toHaveLength(2)
		await act(async () => {
			remove[0]?.click()
		})
		expect(posts).toEqual([
			{
				path: '/api/forum/ext/forum-collections/save',
				body: { collectionId: 'own', threadId: 'thread-11', on: false },
			},
		])
		await act(async () => root.unmount())
	})
})

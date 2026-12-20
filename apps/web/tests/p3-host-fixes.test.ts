import { I18nProvider } from '@lingui/react'
import type { PostDto, ThreadDto, UserDto } from '@pluxum/domain'
import { WebHostProvider } from '@pluxum/sdk/web'
import { act, createElement, Suspense } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NoteCard } from '../app/components/forum/note-card'
import { useExtAction } from '../app/lib/ext-action'
import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { createI18n } from '../app/lib/i18n'
import {
	loadPluginPage,
	PAGE_LOADER_TIMEOUT_MS,
	pluginApiFor,
} from '../app/lib/plugin-pages.server'
import { webHostBridge } from '../app/lib/web-host'
import { DEFAULT_TIME_ZONE, TIME_ZONE_COOKIE, timeZoneFromRequest } from '../app/lib/timezone'
import * as webPlugins from '../app/lib/web-plugins'
import { loadWebPlugins, registerWebPlugin } from '../app/lib/web-plugins'
import { PostFooterSlots, resetPluginSlotComponents } from '../app/slots/slots'

const ORIGIN = 'http://localhost'

function mockLocation(href = 'http://localhost/home') {
	const assign = vi.fn<(url: string) => void>()
	const url = new URL(href)
	Object.defineProperty(window, 'location', {
		configurable: true,
		value: {
			href: url.href,
			origin: url.origin,
			pathname: url.pathname,
			search: url.search,
			assign,
		},
	})
	return assign
}

function ExtActionHarness() {
	const { submit } = useExtAction('my plugin/id')
	return createElement(
		'button',
		{
			type: 'button',
			onClick: () => submit('do/action?x=1', { value: 1 }),
		},
		'send',
	)
}

describe('plugin-epoch', () => {
	const originalFetch = window.fetch
	const originalLocation = window.location

	beforeEach(() => {
		vi.resetModules()
	})

	afterEach(() => {
		window.fetch = originalFetch
		Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
		vi.restoreAllMocks()
	})

	it('rejects protocol-relative and cross-origin targets in pageOfDataRequest', async () => {
		const { pageOfDataRequest } = await import('../app/lib/plugin-epoch')
		expect(pageOfDataRequest(new URL('http://localhost//evil.com.data'))).toBe('/')
		expect(pageOfDataRequest(new URL('http://localhost//evil.com/path.data?x=1'))).toBe('/')
		expect(pageOfDataRequest(new URL('http://localhost/\\evil.com.data'))).toBe('/')
		expect(pageOfDataRequest(new URL('http://localhost/_root.data?_routes=root&a=1'))).toBe('/?a=1')
		expect(pageOfDataRequest(new URL('http://localhost/c/general.data?_routes=a&page=2'))).toBe(
			'/c/general?page=2',
		)
	})

	it('reloads immediately on an epoch-changing GET .data response', async () => {
		const assign = mockLocation()
		const { PLUGIN_EPOCH_HEADER, watchPluginEpoch } = await import('../app/lib/plugin-epoch')
		const fakeFetch = vi.fn<typeof fetch>(
			async () => new Response('{}', { headers: { [PLUGIN_EPOCH_HEADER]: '2' } }),
		)
		window.fetch = fakeFetch
		watchPluginEpoch(1)

		let settled = false
		const pending = window.fetch('/c/general.data?_routes=root&page=2').then(() => {
			settled = true
			return undefined
		})
		await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/c/general?page=2'))
		expect(settled).toBe(false)
		// Keep the intentionally never-resolving promise harmlessly referenced.
		void pending
	})

	it('sets stale on non-navigation epoch change and reloads on next GET .data navigation', async () => {
		const assign = mockLocation()
		const { PLUGIN_EPOCH_HEADER, watchPluginEpoch } = await import('../app/lib/plugin-epoch')
		const fakeFetch = vi.fn<typeof fetch>(
			async () => new Response('{"ok":true}', { headers: { [PLUGIN_EPOCH_HEADER]: '2' } }),
		)
		window.fetch = fakeFetch
		watchPluginEpoch(1)

		const apiRes = await window.fetch('/api/forum/meta')
		expect(apiRes.status).toBe(200)
		expect(assign).not.toHaveBeenCalled()

		void window.fetch('/search.data?q=test')
		await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/search?q=test'))
		expect(fakeFetch).toHaveBeenCalledTimes(1)
	})

	it('forces reload target to / when a stale data request path is protocol-relative', async () => {
		const assign = mockLocation()
		const { PLUGIN_EPOCH_HEADER, watchPluginEpoch } = await import('../app/lib/plugin-epoch')
		const fakeFetch = vi.fn<typeof fetch>(
			async () => new Response('{}', { headers: { [PLUGIN_EPOCH_HEADER]: '2' } }),
		)
		window.fetch = fakeFetch
		watchPluginEpoch(1)

		await window.fetch('/api/forum/meta')
		void window.fetch(new Request('http://localhost//evil.com.data'))
		await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/'))
	})

	it('passes through to original fetch when input URL is malformed', async () => {
		mockLocation()
		const { watchPluginEpoch } = await import('../app/lib/plugin-epoch')
		const fakeFetch = vi.fn<typeof fetch>(async () => new Response('ok'))
		window.fetch = fakeFetch
		watchPluginEpoch(1)

		const response = await window.fetch('http://[invalid')
		expect(response.status).toBe(200)
		expect(fakeFetch).toHaveBeenCalledWith('http://[invalid', undefined)
	})
})

function requestWithCookie(cookie: string): Pick<Request, 'headers'> {
	return {
		headers: new Headers({ cookie }),
	}
}

describe('timezoneFromRequest', () => {
	it('returns DEFAULT_TIME_ZONE on malformed cookie instead of throwing', () => {
		expect(timeZoneFromRequest(requestWithCookie(`${TIME_ZONE_COOKIE}=%E0%A4%A`))).toBe(
			DEFAULT_TIME_ZONE,
		)
	})

	it('returns the decoded valid IANA zone', () => {
		expect(
			timeZoneFromRequest(
				requestWithCookie(`${TIME_ZONE_COOKIE}=${encodeURIComponent('Europe/Berlin')}`),
			),
		).toBe('Europe/Berlin')
	})
})

describe('pluginApiFor path validation', () => {
	const dispatched: string[] = []

	beforeEach(() => {
		dispatched.length = 0
		setInProcessApiFetch(async (request) => {
			dispatched.push(new URL(request.url).pathname)
			return Response.json({ ok: true })
		})
	})

	it.each([
		'/../admin/plugins',
		'/threads/../../admin/plugins',
		'/..\\admin/plugins',
		'/..',
		'//evil.com/x',
		'threads/1',
	])('rejects escaping or invalid path %s without dispatching', async (badPath) => {
		const api = pluginApiFor(new Request(ORIGIN))
		const result = await api.call(badPath)
		expect(result).toMatchObject({
			ok: false,
			status: 400,
			error: { code: 'invalid' },
		})
		expect(dispatched).toEqual([])
	})

	it('allows normal paths under /api/forum/', async () => {
		const api = pluginApiFor(new Request(ORIGIN))
		const result = await api.call('/ext/demo/list')
		expect(result.ok).toBe(true)
		expect(dispatched).toEqual(['/api/forum/ext/demo/list'])
	})
})

describe('useExtAction encoding', () => {
	let container: HTMLDivElement
	let root: Root | undefined

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})

	afterEach(async () => {
		await act(async () => root?.unmount())
		root = undefined
		container.remove()
	})

	it('URL-encodes extId and action segments', async () => {
		let capturedAction: string | undefined
		const router = createMemoryRouter([
			{ path: '/', Component: ExtActionHarness },
			{
				path: '/ext/:extId/:action',
				action: ({ request }) => {
					capturedAction = new URL(request.url).pathname
					return { ok: true, data: null }
				},
			},
		])
		root = createRoot(container)
		await act(async () => {
			root?.render(createElement(RouterProvider, { router }))
		})
		await act(async () => {
			container.querySelector('button')?.click()
		})
		await vi.waitFor(() => {
			expect(capturedAction).toBe('/ext/my%20plugin%2Fid/do%2Faction%3Fx%3D1')
		})
	})
})

describe('plugin-pages.server fixes', () => {
	afterEach(() => {
		vi.useRealTimers()
	})

	beforeEach(async () => {
		await loadWebPlugins()
		setInProcessApiFetch(async (request) => {
			const url = new URL(request.url)
			if (url.pathname === '/api/forum/meta') {
				return Response.json({
					uiSlots: [],
					extensions: ['p3-pages-new-ext', 'p3-pages-sync-ext', 'p3-pages-slow-ext'],
					viewer: { user: { id: 'u1', handle: 'ann', displayName: 'Ann' }, roles: [] },
				})
			}
			return Response.json({ ok: true })
		})
	})

	it('does not treat a plugin route ending in /new as a thread detail for ?page=', async () => {
		registerWebPlugin('p3-pages-new-ext', {
			pages: [
				{
					path: '/p3-items/new',
					list: true,
					loader: ({ page }) => ({ data: { page } }),
					component: () => null,
				},
			],
		})
		const result = await loadPluginPage(
			new Request(`${ORIGIN}/p3-items/new?page=3`),
			new URL(`${ORIGIN}/p3-items/new?page=3`),
			false,
		)
		expect(result.data).toEqual({ page: 3 })
	})

	it('handles synchronous throw in page loader alongside async detail loader cleanly', async () => {
		let detailResolved = false
		registerWebPlugin('p3-pages-sync-ext', {
			pages: [
				{
					path: '/p3-sync-throw',
					loader: () => {
						throw new Error('sync boom')
					},
					detail: {
						path: ':id',
						loader: async () => {
							await Promise.resolve()
							detailResolved = true
							return { data: { ok: true } }
						},
						component: () => null,
					},
					component: () => null,
				},
			],
		})

		await expect(
			loadPluginPage(
				new Request(`${ORIGIN}/p3-sync-throw/123`),
				new URL(`${ORIGIN}/p3-sync-throw/123`),
				false,
			),
		).rejects.toThrow('sync boom')
		await Promise.resolve()
		expect(detailResolved).toBe(true)
	})

	it('aborts the loader AbortSignal and rejects with 504 on timeout', async () => {
		vi.useFakeTimers()
		let loaderSignal: AbortSignal | undefined
		let apiSignalAborted = false
		setInProcessApiFetch(async (request) => {
			const url = new URL(request.url)
			if (url.pathname === '/api/forum/meta') {
				return Response.json({
					uiSlots: [],
					extensions: ['p3-pages-slow-ext'],
					viewer: { user: null, roles: [] },
				})
			}
			return await new Promise<Response>((_resolve, reject) => {
				request.signal.addEventListener('abort', () => {
					apiSignalAborted = true
					reject(new DOMException('aborted', 'AbortError'))
				})
			})
		})
		registerWebPlugin('p3-pages-slow-ext', {
			pages: [
				{
					path: '/p3-slow',
					loader: async ({ request, api }) => {
						loaderSignal = request.signal
						return { data: await api.call('/slow-endpoint') }
					},
					component: () => null,
				},
			],
		})

		const loadPromise = loadPluginPage(
			new Request(`${ORIGIN}/p3-slow`),
			new URL(`${ORIGIN}/p3-slow`),
			false,
		)
		const assertion = loadPromise.then(
			() => {
				throw new Error('expected timeout')
			},
			(error: unknown) => {
				const init = typeof error === 'object' && error !== null ? Reflect.get(error, 'init') : null
				const status =
					typeof init === 'object' && init !== null ? Reflect.get(init, 'status') : null
				return status
			},
		)

		await vi.advanceTimersByTimeAsync(PAGE_LOADER_TIMEOUT_MS + 10)
		expect(await assertion).toBe(504)
		expect(loaderSignal?.aborted).toBe(true)
		expect(apiSignalAborted).toBe(true)
	})
})

function renderWithHost(router: ReturnType<typeof createMemoryRouter>) {
	return createElement(I18nProvider, {
		i18n: createI18n(),
		// oxlint-disable-next-line react/no-children-prop -- React 19 types require children in props for createElement without JSX
		children: createElement(WebHostProvider, {
			bridge: webHostBridge,
			// oxlint-disable-next-line react/no-children-prop -- React 19 types require children in props for createElement without JSX
			children: createElement(RouterProvider, { router }),
		}),
	})
}

describe('pluginSlotComponent isolation and cache invalidation', () => {
	let container: HTMLDivElement
	let root: Root | undefined

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		resetPluginSlotComponents()
	})

	afterEach(async () => {
		await act(async () => root?.unmount())
		root = undefined
		container.remove()
	})

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal fixture fields
	const POST = {
		id: 'p-slot',
		threadId: 't-slot',
		number: 1,
		parentId: null,
		replyTo: null,
		author: { id: 'u1', handle: 'ann', displayName: 'Ann' },
		body: 'hi',
		bodyHtml: '<p>hi</p>',
		bodyFormat: 'markdown',
		createdAt: '2026-12-01T00:00:00.000Z',
		editedAt: null,
		deleted: false,
		can: { edit: false, delete: false },
		ext: {},
	} as unknown as PostDto

	it('isolates a suspending slot with Suspense so siblings still render', async () => {
		const never = new Promise<void>(() => undefined)
		registerWebPlugin('p3-suspend-ext', {
			slots: {
				'post.footer': () => {
					throw never
				},
			},
		})
		registerWebPlugin('p3-ok-ext', {
			slots: {
				'post.footer': () => createElement('span', { 'data-ok-slot': true }, 'ok'),
			},
		})

		const meta = {
			extensions: ['p3-suspend-ext', 'p3-ok-ext'],
			uiSlots: [
				{ slot: 'post.footer', extId: 'p3-suspend-ext' },
				{ slot: 'post.footer', extId: 'p3-ok-ext' },
			],
			viewer: { user: null, roles: [] },
		}
		const router = createMemoryRouter([
			{
				id: 'root',
				path: '/',
				loader: () => ({ meta }),
				Component: () =>
					createElement(
						Suspense,
						{ fallback: createElement('div', { 'data-outer-fallback': true }, 'loading') },
						createElement(PostFooterSlots, { post: POST }),
					),
			},
		])
		root = createRoot(container)
		await act(async () => {
			root?.render(renderWithHost(router))
		})
		expect(container.querySelector('[data-outer-fallback]')).toBeNull()
		expect(container.querySelector('[data-ok-slot]')?.textContent).toBe('ok')
	})

	it('rebuilds the wrapped slot component when the registered raw component changes', async () => {
		const spy = vi.spyOn(webPlugins, 'webPluginSpec')
		spy.mockImplementation((extId) =>
			extId === 'p3-swap-ext'
				? { slots: { 'post.footer': () => createElement('span', { 'data-ver': '1' }, 'v1') } }
				: undefined,
		)
		const meta = {
			extensions: ['p3-swap-ext'],
			uiSlots: [{ slot: 'post.footer', extId: 'p3-swap-ext' }],
			viewer: { user: null, roles: [] },
		}
		const router = createMemoryRouter([
			{
				id: 'root',
				path: '/',
				loader: () => ({ meta }),
				Component: () => createElement(PostFooterSlots, { post: POST }),
			},
		])
		root = createRoot(container)
		await act(async () => {
			root?.render(renderWithHost(router))
		})
		expect(container.querySelector('[data-ver="1"]')).not.toBeNull()

		spy.mockImplementation((extId) =>
			extId === 'p3-swap-ext'
				? { slots: { 'post.footer': () => createElement('span', { 'data-ver': '2' }, 'v2') } }
				: undefined,
		)
		await act(async () => {
			await router.revalidate()
		})
		expect(container.querySelector('[data-ver="2"]')).not.toBeNull()
		spy.mockRestore()
	})
})

describe('NoteCard replaceable PostBody', () => {
	let container: HTMLDivElement
	let root: Root | undefined

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})

	afterEach(async () => {
		await act(async () => root?.unmount())
		root = undefined
		container.remove()
	})

	it('routes both opening and latestReply bodyHtml through replaceable PostBody', async () => {
		const author: UserDto = { id: 'u1', handle: 'ann', displayName: 'Ann' }
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal fixture fields
		const opening = {
			id: 'p-open',
			threadId: 't-note',
			number: 1,
			parentId: null,
			replyTo: null,
			author,
			body: 'opening text',
			bodyHtml: '<p>opening text</p>',
			bodyFormat: 'markdown',
			createdAt: '2026-12-01T00:00:00.000Z',
			editedAt: null,
			deleted: false,
			can: { edit: false, delete: false },
			ext: {},
		} as unknown as PostDto
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal fixture fields
		const latestReply = {
			...opening,
			id: 'p-reply',
			number: 2,
			body: 'reply text',
			bodyHtml: '<p>reply text</p>',
		} as unknown as PostDto
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal fixture fields
		const thread = {
			id: 't-note',
			ref: 't-note',
			kind: 'note',
			title: '',
			author,
			pinned: false,
			locked: false,
			replyCount: 1,
			createdAt: '2026-12-01T00:00:00.000Z',
			lastPostAt: '2026-12-01T00:00:00.000Z',
			opening,
			latestReply,
			ext: {},
		} as unknown as ThreadDto

		registerWebPlugin('a-note-body-replace', {
			replace: {
				PostBody: ({ post, variant }) =>
					createElement('div', { 'data-replaced-post': post.id, 'data-variant': variant }, post.id),
			},
		})

		const meta = {
			extensions: ['a-note-body-replace'],
			uiSlots: [],
			viewer: { user: null, roles: [] },
		}
		const router = createMemoryRouter([
			{
				id: 'root',
				path: '/',
				loader: () => ({ meta }),
				Component: () =>
					createElement('ul', null, createElement(NoteCard, { thread, href: '/t/t-note' })),
			},
		])
		root = createRoot(container)
		await act(async () => {
			root?.render(renderWithHost(router))
		})
		expect(container.querySelector('[data-replaced-post="p-open"]')).not.toBeNull()
		expect(container.querySelector('[data-replaced-post="p-reply"]')).not.toBeNull()
	})
})

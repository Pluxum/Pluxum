// The notifications page now served from `@pluxum/notifications/web`: the route table, the
// loader against the host's in-process API, and the page drawn through the host bridge.
import type { NotificationDto, UserDto } from '@pluxum/domain'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'
import { meta as pluginPageMeta, shouldRevalidate } from '../app/routes/plugin-page'
import {
	failureOf,
	matchedIds,
	pageArgs,
	renderPage,
	runPage,
	statusOf,
} from './fixtures/page-harness'

const ann: UserDto = { id: 'u1', handle: 'ann', displayName: 'Ann' }
const bob: UserDto = { id: 'u2', handle: 'bob', displayName: 'Bob' }

let running: string[] = []
let viewer: UserDto | null = ann
let unread = 2
const apiCalls: string[] = []
const posts: Array<{ path: string; body: unknown }> = []
let listStatus = 200

function notification(id: string, read: boolean): NotificationDto {
	return {
		id,
		recipientId: 'u1',
		kind: 'reply',
		title: `Notice ${id}`,
		titleKey: null,
		titleParams: null,
		body: 'Somebody replied',
		path: '/t/1#post-2',
		threadId: '1',
		postId: '2',
		actor: bob,
		read,
		readAt: read ? '2026-12-02T00:00:00.000Z' : null,
		createdAt: '2026-12-01T00:00:00.000Z',
	}
}

function metaBody() {
	return {
		uiSlots: running.map((extId) => ({ slot: 'shell.actions', extId })),
		extensions: running,
		viewer: { user: viewer, roles: [], permissions: [] },
		auth: { loginAvailable: true, provider: true, providerLabel: null, password: true },
	}
}

function installFakeApi() {
	setInProcessApiFetch((request) => {
		const url = new URL(request.url)
		apiCalls.push(`${url.pathname}${url.search}`)
		if (url.pathname === '/api/forum/meta') return Promise.resolve(Response.json(metaBody()))
		if (url.pathname === '/api/forum/ext/forum-notifications/list') {
			if (listStatus !== 200) {
				return Promise.resolve(
					Response.json(
						{ error: { code: 'unauthenticated', message: 'no' } },
						{ status: listStatus },
					),
				)
			}
			const unreadOnly = url.searchParams.get('unreadOnly') === 'true'
			const items = unreadOnly
				? [notification('n1', false), notification('n3', false)]
				: [notification('n1', false), notification('n2', true), notification('n3', false)]
			return Promise.resolve(
				Response.json({
					items,
					page: Number(url.searchParams.get('page') ?? '1'),
					pageSize: 20,
					total: items.length,
					unreadCount: unread,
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
	running = ['forum-notifications']
	viewer = ann
	unread = 2
	listStatus = 200
	apiCalls.length = 0
	posts.length = 0
	installFakeApi()
})

describe('notifications web entry', () => {
	it('serves /notifications as a page with the page layer and the nav, beside the bell', () => {
		const spec = webPluginSpec('forum-notifications')
		expect(typeof spec?.slots?.['shell.actions']).toBe('function')
		expect(spec?.pages).toHaveLength(1)
		expect(spec?.pages?.[0]).toMatchObject({ path: '/notifications', nav: true })
		expect(spec?.pages?.[0]?.list).toBeUndefined()
	})

	it('is mounted through the plugin page routes, not a core route', () => {
		expect(matchedIds('/notifications')).toEqual(['routes/forum-stage', 'routes/plugin-page-1'])
	})
})

describe('notifications page loader', () => {
	it('reads the first page of everything, titled in the visitor language', async () => {
		const result = await runPage('/notifications')
		expect(result).toMatchObject({
			extId: 'forum-notifications',
			path: '/notifications',
			title: '通知',
			data: { unreadOnly: false, notifications: { total: 3, unreadCount: 2 } },
			stage: { layer: 'page', nav: true, wide: false },
		})
		expect(apiCalls).toContain('/api/forum/ext/forum-notifications/list')
	})

	it('reads the unread ones and a later page from the URL', async () => {
		const unreadOnly = await runPage('/notifications?unread=1')
		expect(unreadOnly.data).toMatchObject({ unreadOnly: true, notifications: { total: 2 } })
		expect(apiCalls).toContain('/api/forum/ext/forum-notifications/list?unreadOnly=true')
		await runPage('/notifications?unreadOnly=true&page=3')
		expect(apiCalls).toContain('/api/forum/ext/forum-notifications/list?unreadOnly=true&page=3')
	})

	it('asks a visitor to sign in without calling the plugin, and so when it answers 401', async () => {
		viewer = null
		expect((await runPage('/notifications')).data).toEqual({
			unreadOnly: false,
			notifications: null,
		})
		expect(apiCalls.some((call) => call.includes('/forum-notifications/'))).toBe(false)
		viewer = ann
		listStatus = 401
		expect((await runPage('/notifications')).data).toMatchObject({ notifications: null })
	})

	it('answers 404 while forum-notifications is stopped', async () => {
		running = []
		expect(statusOf(await failureOf(runPage('/notifications')))).toBe(404)
	})

	it('puts the title in the page title', async () => {
		const loaderData = await runPage('/notifications')
		type MetaArgs = Parameters<typeof pluginPageMeta>[0]
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- meta reads only the page's loader data and the root match
		const args = { loaderData, matches: [{ loaderData: undefined }] } as unknown as MetaArgs
		expect(JSON.stringify(pluginPageMeta(args))).toContain('通知')
	})

	it('reloads on every change, as a page that is not a list', () => {
		expect(shouldRevalidate(pageArgs('/notifications', '/notifications?unread=1'))).toBe(true)
	})
})

describe('notifications page component', () => {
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

	const draw = (path: string) => renderPage(container, path, metaBody())
	const rows = () => container.querySelectorAll('[data-testid="notification-row"]')

	it('lists the notifications with the unread filter and the count', async () => {
		const { root } = await draw('/notifications')
		expect(rows()).toHaveLength(3)
		expect(container.textContent).toContain('Notice n1')
		expect(container.textContent).toContain('全部通知')
		expect(container.textContent).toContain('未读(2)')
		const hrefs = [...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))
		expect(hrefs).toContain('/notifications?unread=1')
		expect(hrefs).toContain('/t/1#post-2')
		await act(async () => root.unmount())
	})

	it('marks one notification read through the plugin action', async () => {
		const { root } = await draw('/notifications')
		const mark = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
			(button) => button.textContent === '标为已读',
		)
		await act(async () => {
			mark?.click()
		})
		expect(posts).toEqual([
			{ path: '/api/forum/ext/forum-notifications/mark-read', body: { id: 'n1' } },
		])
		await act(async () => root.unmount())
	})

	it('marks everything read through the plugin action, then reloads the page', async () => {
		const { root } = await draw('/notifications')
		const before = apiCalls.filter((call) => call.includes('/forum-notifications/list')).length
		const all = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
			(button) => button.textContent === '全部标为已读',
		)
		await act(async () => {
			all?.click()
		})
		expect(posts).toEqual([{ path: '/api/forum/ext/forum-notifications/mark-all-read', body: {} }])
		expect(apiCalls.filter((call) => call.includes('/forum-notifications/list')).length).toBe(
			before + 1,
		)
		await act(async () => root.unmount())
	})

	it('shows a visitor the sign-in prompt', async () => {
		viewer = null
		const { root } = await draw('/notifications')
		expect(container.textContent).toContain('请先登录')
		expect(container.querySelector('a[href="/login?returnTo=%2Fnotifications"]')).not.toBeNull()
		expect(rows()).toHaveLength(0)
		await act(async () => root.unmount())
	})

	it('titles the list by the unread filter', async () => {
		const { root } = await draw('/notifications?unread=1')
		expect(container.textContent).toContain('未读通知')
		await act(async () => root.unmount())
	})
})

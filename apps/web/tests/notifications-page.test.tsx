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

describe('notifications web entry & loader', () => {
	it('registers /notifications as a page with nav through the plugin page routes', () => {
		const spec = webPluginSpec('forum-notifications')
		expect(typeof spec?.slots?.['shell.actions']).toBe('function')
		expect(spec?.pages).toHaveLength(1)
		expect(spec?.pages?.[0]).toMatchObject({ path: '/notifications', nav: true, aside: true })
		expect(spec?.pages?.[0]?.panel).toBeTypeOf('function')
		expect(spec?.pages?.[0]?.list).toBeUndefined()
		expect(matchedIds('/notifications')).toEqual(['routes/forum-stage', 'routes/plugin-page-1'])
		expect(shouldRevalidate(pageArgs('/notifications', '/notifications?unread=1'))).toBe(true)
	})

	it('loads list, unread filter, pagination, and page title', async () => {
		const all = await runPage('/notifications')
		expect(all).toMatchObject({
			extId: 'forum-notifications',
			path: '/notifications',
			title: '通知',
			data: { unreadOnly: false, notifications: { total: 3, unreadCount: 2 } },
			stage: { layer: 'page', nav: true, wide: false, aside: true },
		})
		type MetaArgs = Parameters<typeof pluginPageMeta>[0]
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- meta reads only the page's loader data and the root match
		const args = { loaderData: all, matches: [{ loaderData: undefined }] } as unknown as MetaArgs
		expect(JSON.stringify(pluginPageMeta(args))).toContain('通知')

		const unreadOnly = await runPage('/notifications?unread=1')
		expect(unreadOnly.data).toMatchObject({ unreadOnly: true, notifications: { total: 2 } })
		expect(apiCalls).toContain('/api/forum/ext/forum-notifications/list?unreadOnly=true')
		await runPage('/notifications?unreadOnly=true&page=3')
		expect(apiCalls).toContain('/api/forum/ext/forum-notifications/list?unreadOnly=true&page=3')
	})

	it('gates signed-out/401 visitors and returns 404 while stopped', async () => {
		viewer = null
		expect((await runPage('/notifications')).data).toEqual({
			unreadOnly: false,
			notifications: null,
		})
		expect(apiCalls.some((call) => call.includes('/forum-notifications/'))).toBe(false)
		viewer = ann
		listStatus = 401
		expect((await runPage('/notifications')).data).toMatchObject({ notifications: null })
		running = []
		expect(statusOf(await failureOf(runPage('/notifications')))).toBe(404)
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
	const current = () =>
		container.querySelector('nav[aria-label="通知筛选"] [aria-current="true"]')?.textContent
	const rows = () => container.querySelectorAll('[data-testid="notification-row"]')

	it('lists notifications, filters unread, marks one or all read, and prompts guests', async () => {
		let view = await draw('/notifications')
		expect(rows()).toHaveLength(3)
		expect(container.textContent).toContain('Notice n1')
		expect(current()).toBe('全部')
		expect(container.textContent).toContain('未读2')
		const hrefs = [...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))
		expect(hrefs).toContain('/notifications?unread=1')
		expect(hrefs).toContain('/t/1#post-2')
		const mark = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
			(button) => button.getAttribute('aria-label')?.startsWith('标为已读') === true,
		)
		await act(async () => {
			mark?.click()
		})
		expect(posts[0]).toEqual({
			path: '/api/forum/ext/forum-notifications/mark-read',
			body: { id: 'n1' },
		})

		const before = apiCalls.filter((call) => call.includes('/forum-notifications/list')).length
		const all = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
			(button) => button.getAttribute('aria-label') === '全部标为已读',
		)
		await act(async () => {
			all?.click()
		})
		expect(posts[1]).toEqual({
			path: '/api/forum/ext/forum-notifications/mark-all-read',
			body: {},
		})
		expect(apiCalls.filter((call) => call.includes('/forum-notifications/list')).length).toBe(
			before + 1,
		)
		await act(async () => view.root.unmount())

		view = await draw('/notifications?unread=1')
		expect(current()).toContain('未读')
		await act(async () => view.root.unmount())

		viewer = null
		view = await draw('/notifications')
		expect(container.textContent).toContain('请先登录')
		expect(container.querySelector('a[href="/login?returnTo=%2Fnotifications"]')).not.toBeNull()
		expect(rows()).toHaveLength(0)
		await act(async () => view.root.unmount())
	})
})

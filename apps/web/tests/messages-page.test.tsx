// The inbox now served from `@pluxum/social/web`: `/messages` as a page with the conversation
// at `/messages/:id` as its detail. The route table, the loaders against the host's in-process API,
// and the pages drawn through the host bridge, on the host's one live connection.
import type { UserDto } from '@pluxum/domain'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'
import { resolvePluginPage } from '../app/lib/plugin-pages'
import { defineStage, resolveStage } from '../app/lib/stage'
import { handle as pluginPageHandle } from '../app/routes/plugin-page'
import { failureOf, matchedIds, renderPage, runPage, statusOf } from './fixtures/page-harness'

const ann: UserDto = { id: 'u1', handle: 'ann', displayName: 'Ann' }
const bob: UserDto = { id: 'u2', handle: 'bob', displayName: 'Bob' }
const members = [ann, bob]

let running: string[] = []
let viewer: UserDto | null = ann
const apiCalls: string[] = []
const posts: Array<{ path: string; body: unknown }> = []

function message(seq: number, author: UserDto, body: string) {
	return {
		id: `m${seq}`,
		seq,
		conversationId: 'c1',
		author,
		body,
		createdAt: '2026-12-01T00:00:00.000Z',
	}
}

const conversation = (id: string, unread: number, title = '') => ({
	id,
	kind: 'direct' as const,
	title,
	ownerId: 'u1',
	members,
	lastMessage: message(2, bob, `Last in ${id}`),
	unread,
	updatedAt: '2026-12-01T00:00:00.000Z',
})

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
		if (url.pathname === '/api/forum/ext/forum-messages/list') {
			return Promise.resolve(
				Response.json({ items: [conversation('c1', 2), conversation('c2', 0, 'Team')], unread: 2 }),
			)
		}
		if (url.pathname === '/api/forum/ext/forum-messages/get') {
			const id = url.searchParams.get('id') ?? ''
			if (id === 'gone') {
				return Promise.resolve(
					Response.json({ error: { code: 'not_found', message: 'missing' } }, { status: 404 }),
				)
			}
			return Promise.resolve(
				Response.json({
					conversation: conversation(id, 2),
					messages: [
						message(1, ann, 'Hello Bob https://example.com/x.'),
						message(2, bob, 'Hi Ann'),
					],
					hasMore: false,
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
	running = ['forum-messages']
	viewer = ann
	apiCalls.length = 0
	posts.length = 0
	installFakeApi()
})

describe('messages web entry & loaders', () => {
	it('registers /messages as a page with its list as the second column through the plugin page routes', () => {
		const spec = webPluginSpec('forum-messages')
		expect(typeof spec?.slots?.['shell.actions']).toBe('function')
		expect(spec?.pages).toHaveLength(1)
		const page = spec?.pages?.[0]
		expect(page).toMatchObject({ path: '/messages', nav: true, aside: true })
		expect(page?.list).toBeUndefined()
		expect(page?.detail?.path).toBe(':id')
		expect(matchedIds('/messages')).toEqual(['routes/forum-stage', 'routes/plugin-page-1'])
		expect(matchedIds('/messages/c1')).toEqual(['routes/forum-stage', 'routes/plugin-page-2'])

		const open = resolvePluginPage('/messages/c1', null)
		expect(open?.page.path).toBe('/messages')
		expect(open?.detail?.params).toEqual({ id: 'c1' })
		expect(resolvePluginPage('/messages', null)?.detail).toBeNull()
		expect(resolvePluginPage('/messages/t/5', null)).toBeNull()
		expect(resolvePluginPage('/messages/c1/more', null)).toBeNull()
	})

	it('loads conversations and open detail while keeping page layer stage metadata', async () => {
		const listResult = await runPage('/messages')
		expect(listResult).toMatchObject({
			extId: 'forum-messages',
			path: '/messages',
			title: '私信',
			detail: null,
			data: { viewerId: 'u1', list: { unread: 2 } },
			stage: { layer: 'page', nav: true, wide: false, aside: true },
		})
		expect(apiCalls).toContain('/api/forum/ext/forum-messages/list')
		expect(apiCalls.some((call) => call.includes('/forum-messages/get'))).toBe(false)

		const detailResult = await runPage('/messages/c1')
		expect(detailResult).toMatchObject({
			listPath: '/messages',
			params: { id: 'c1' },
			data: { viewerId: 'u1' },
			detail: { path: ':id', data: { hasMore: false } },
			stage: { layer: 'page', nav: true, wide: false, aside: true },
		})
		expect(apiCalls).toContain('/api/forum/ext/forum-messages/get?id=c1')

		const stage = resolveStage(
			[
				{
					id: 'routes/plugin-page-2',
					pathname: '/messages/c1',
					handle: pluginPageHandle,
					loaderData: detailResult,
				},
			],
			new URL('/messages/c1', 'http://localhost'),
		)
		expect(stage).toMatchObject({ depth: 0, nav: true, aside: true, listPath: null })
		expect(defineStage({ layer: 'detail' }).stage.layer).toBe('detail')
	})

	it('gates guests without calling the plugin and returns 404 when missing or stopped', async () => {
		viewer = null
		expect((await runPage('/messages')).data).toEqual({ viewerId: null, list: null })
		expect((await runPage('/messages/c1')).detail?.data).toBeNull()
		expect(apiCalls.some((call) => call.includes('/forum-messages/'))).toBe(false)

		viewer = ann
		expect(statusOf(await failureOf(runPage('/messages/gone')))).toBe(404)
		running = []
		expect(statusOf(await failureOf(runPage('/messages')))).toBe(404)
		expect(statusOf(await failureOf(runPage('/messages/c1')))).toBe(404)
	})
})

describe('messages page component', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
			// The host's live connection long-polls: it stays quiet.
			if (input.includes('/forum-messages/poll')) return new Promise<Response>(() => undefined)
			const body: unknown =
				init?.body === undefined
					? null
					: JSON.parse(typeof init.body === 'string' ? init.body : 'null')
			posts.push({ path: input, body })
			if (input.endsWith('/send')) {
				return Promise.resolve(
					Response.json(message(3, ann, String(Reflect.get(body ?? {}, 'body')))),
				)
			}
			if (input.endsWith('/read')) return Promise.resolve(Response.json({ unread: 0 }))
			if (input.endsWith('/list')) {
				return Promise.resolve(Response.json({ items: [conversation('c1', 0)], unread: 0 }))
			}
			return Promise.resolve(Response.json({ ok: true }))
		})
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		container.remove()
	})

	const draw = (path: string) => renderPage(container, path, metaBody())
	/** A phone has room for one of the two panes; the other is there for wide screens only. */
	const phoneShowsList = () =>
		container.querySelector('[data-side-pane]')?.classList.contains('max-lg:hidden') === false
	const sidePane = () => container.querySelector('[data-side-pane]')
	const pressFold = (label: string) =>
		act(async () => {
			container
				.querySelector('[data-side-pane]')
				?.parentElement?.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)
				?.click()
		})
	const button = (label: string) =>
		[...container.querySelectorAll<HTMLButtonElement>('button')].find((candidate) =>
			candidate.textContent?.includes(label),
		)

	it('lists the conversations with their unread counts and nothing open', async () => {
		const { root } = await draw('/messages')
		expect(container.textContent).toContain('私信')
		expect(container.textContent).toContain('Bob')
		expect(container.textContent).toContain('Team')
		expect(container.textContent).toContain('Last in c1')
		expect(container.textContent).toContain('选择一个会话')
		const row = container.querySelector('a[href="/messages/c1"]')
		expect(row?.textContent).toContain('2')
		expect(container.querySelector('a[href="/messages/c2"]')).not.toBeNull()
		expect(phoneShowsList()).toBe(true)
		await act(async () => root.unmount())
	})

	it('folds the list away with the button in its head, and remembers it for this page', async () => {
		const { root } = await draw('/messages')
		expect(sidePane()?.classList.contains('lg:w-0')).toBe(false)
		await pressFold('收起侧栏')
		// Folded on wide screens only: a phone still shows the list.
		expect(sidePane()?.classList.contains('lg:w-0')).toBe(true)
		expect(phoneShowsList()).toBe(true)
		expect(document.cookie).toContain('forum_side_folded=messages')
		await pressFold('展开侧栏')
		expect(sidePane()?.classList.contains('lg:w-0')).toBe(false)
		await act(async () => root.unmount())
	})

	it('opens a conversation inside the page, which keeps its list while conversations change', async () => {
		const { router, root } = await draw('/messages')
		const nav = container.querySelector('nav[aria-label="会话"]')
		expect(nav).not.toBeNull()
		await act(async () => {
			await router.navigate('/messages/c1')
		})
		expect(phoneShowsList()).toBe(false)
		expect(container.querySelector('nav[aria-label="会话"]')).toBe(nav)
		expect(container.textContent).toContain('Hello Bob')
		expect(container.textContent).toContain('Hi Ann')
		// Web addresses in a message are links.
		expect(container.querySelector('a[href="https://example.com/x"]')?.textContent).toBe(
			'https://example.com/x',
		)
		expect(container.querySelector('a[aria-label="返回私信列表"]')?.getAttribute('href')).toBe(
			'/messages',
		)
		expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe(
			'/messages/c1',
		)
		expect(container.textContent).not.toContain('选择一个会话')

		await act(async () => {
			await router.navigate('/messages/c2')
		})
		expect(container.querySelector('nav[aria-label="会话"]')).toBe(nav)
		expect(apiCalls).toContain('/api/forum/ext/forum-messages/get?id=c2')

		await act(async () => {
			await router.navigate('/messages')
		})
		expect(phoneShowsList()).toBe(true)
		expect(container.querySelector('nav[aria-label="会话"]')).toBe(nav)
		expect(container.textContent).toContain('选择一个会话')
		await act(async () => root.unmount())
	})

	it('marks conversations read and syncs notifications only when inbox runs', async () => {
		running = ['forum-messages']
		let view = await draw('/messages/c1')
		expect(posts).toContainEqual({
			path: '/api/forum/ext/forum-messages/read',
			body: { conversationId: 'c1', seq: 2 },
		})
		expect(posts.some((post) => post.path.endsWith('/forum-messages/list'))).toBe(true)
		expect(posts.some((post) => post.path.includes('forum-notifications'))).toBe(false)
		await act(async () => view.root.unmount())

		posts.length = 0
		running = ['forum-messages', 'forum-notifications']
		view = await draw('/messages/c1')
		expect(posts).toContainEqual({
			path: '/api/forum/ext/forum-notifications/mark-read-path',
			body: { path: '/messages/c1' },
		})
		await act(async () => view.root.unmount())
	})

	it('sends a message, opens the new-chat dialog, and prompts signed-out visitors', async () => {
		const view = await draw('/messages/c1')
		const field = container.querySelector<HTMLTextAreaElement>('textarea')
		await act(async () => {
			if (field !== null) {
				Reflect.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
					field,
					'See you',
				)
				field.dispatchEvent(new Event('input', { bubbles: true }))
			}
		})
		await act(async () => {
			container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')?.click()
		})
		expect(posts).toContainEqual({
			path: '/api/forum/ext/forum-messages/send',
			body: { conversationId: 'c1', body: 'See you' },
		})
		expect(container.textContent).toContain('See you')
		await act(async () => view.root.unmount())

		const listView = await draw('/messages')
		await act(async () => {
			button('发起聊天')?.click()
		})
		expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('发起聊天')
		expect(document.body.querySelector('input[aria-label="添加成员"]')).not.toBeNull()
		await act(async () => listView.root.unmount())

		viewer = null
		const guestView = await draw('/messages/c1')
		expect(container.textContent).toContain('请先登录')
		expect(container.querySelector('a[href^="/login?returnTo=%2Fmessages"]')).not.toBeNull()
		expect(container.querySelector('textarea')).toBeNull()
		await act(async () => guestView.root.unmount())
	})

	it('reports a message without leaving the conversation', async () => {
		running = ['forum-messages', 'forum-moderation']
		const view = await draw('/messages/c1')
		await act(async () => {
			container.querySelector<HTMLButtonElement>('button[aria-label="举报这条私信"]')?.click()
		})
		const dialog = document.body.querySelector('[role="dialog"]')
		const field = dialog?.querySelector<HTMLTextAreaElement>('textarea')
		await act(async () => {
			Reflect.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
				field,
				'Spam',
			)
			field?.dispatchEvent(new Event('input', { bubbles: true }))
		})
		const submit = new Event('submit', { bubbles: true, cancelable: true })
		await act(async () => {
			dialog?.querySelector('form')?.dispatchEvent(submit)
		})
		// A native submission would reload the page and drop the outcome.
		expect(submit.defaultPrevented).toBe(true)
		expect(posts).toContainEqual({
			path: '/api/forum/ext/forum-moderation/report',
			body: { targetType: 'message', targetId: 'm2', reason: 'Spam' },
		})
		expect(container.textContent).toContain('已举报')
		await act(async () => view.root.unmount())
	})
})

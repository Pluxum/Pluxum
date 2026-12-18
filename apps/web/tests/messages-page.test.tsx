// The inbox now served from `@pluxum/messages/web`: `/messages` as a page with the conversation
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

describe('messages web entry', () => {
	it('serves /messages as a wide page with the conversation as its detail, beside its slots', () => {
		const spec = webPluginSpec('forum-messages')
		expect(typeof spec?.slots?.['shell.actions']).toBe('function')
		expect(spec?.pages).toHaveLength(1)
		const page = spec?.pages?.[0]
		expect(page).toMatchObject({ path: '/messages', nav: true, wide: true })
		expect(page?.list).toBeUndefined()
		expect(page?.detail?.path).toBe(':id')
	})

	it('is mounted through the plugin page routes, with no core route of its own', () => {
		expect(matchedIds('/messages')).toEqual(['routes/forum-stage', 'routes/plugin-page-1'])
		expect(matchedIds('/messages/c1')).toEqual(['routes/forum-stage', 'routes/plugin-page-2'])
	})

	it('matches the conversation as the detail of /messages, and a thread of nothing', () => {
		const open = resolvePluginPage('/messages/c1', null)
		expect(open?.page.path).toBe('/messages')
		expect(open?.detail?.params).toEqual({ id: 'c1' })
		expect(resolvePluginPage('/messages', null)?.detail).toBeNull()
		expect(resolvePluginPage('/messages/t/5', null)).toBeNull()
		expect(resolvePluginPage('/messages/c1/more', null)).toBeNull()
	})
})

describe('messages page loaders', () => {
	it('reads the conversations for the list', async () => {
		const result = await runPage('/messages')
		expect(result).toMatchObject({
			extId: 'forum-messages',
			path: '/messages',
			title: '私信',
			detail: null,
			data: { viewerId: 'u1', list: { unread: 2 } },
			stage: { layer: 'page', nav: true, wide: true },
		})
		expect(apiCalls).toContain('/api/forum/ext/forum-messages/list')
		expect(apiCalls.some((call) => call.includes('/forum-messages/get'))).toBe(false)
	})

	it('reads the conversation beside the list for /messages/:id', async () => {
		const result = await runPage('/messages/c1')
		expect(result).toMatchObject({
			listPath: '/messages',
			params: { id: 'c1' },
			data: { viewerId: 'u1' },
			detail: { path: ':id', data: { hasMore: false } },
			stage: { layer: 'page', nav: true, wide: true },
		})
		expect(apiCalls).toContain('/api/forum/ext/forum-messages/list')
		expect(apiCalls).toContain('/api/forum/ext/forum-messages/get?id=c1')
	})

	it('keeps the page layer when a conversation opens: the page decides the split itself', async () => {
		const loaderData = await runPage('/messages/c1')
		const stage = resolveStage(
			[
				{
					id: 'routes/plugin-page-2',
					pathname: '/messages/c1',
					handle: pluginPageHandle,
					loaderData,
				},
			],
			new URL('/messages/c1', 'http://localhost'),
		)
		expect(stage).toMatchObject({ depth: 0, nav: true, wide: true, listPath: null })
		// No detail layer is involved: the stage's own detail layer is a thread's.
		expect(defineStage({ layer: 'detail' }).stage.layer).toBe('detail')
	})

	it('asks a visitor to sign in without calling the plugin', async () => {
		viewer = null
		expect((await runPage('/messages')).data).toEqual({ viewerId: null, list: null })
		const open = await runPage('/messages/c1')
		expect(open.detail?.data).toBeNull()
		expect(apiCalls.some((call) => call.includes('/forum-messages/'))).toBe(false)
	})

	it('answers 404 for a conversation the member is not in, and while forum-messages is stopped', async () => {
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
		expect(container.querySelector('.messages-frame--open')).toBeNull()
		await act(async () => root.unmount())
	})

	it('opens a conversation inside the page, which keeps its list while conversations change', async () => {
		const { router, root } = await draw('/messages')
		const nav = container.querySelector('nav[aria-label="会话"]')
		expect(nav).not.toBeNull()
		await act(async () => {
			await router.navigate('/messages/c1')
		})
		expect(container.querySelector('.messages-frame--open')).not.toBeNull()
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
		expect(container.querySelector('.messages-frame--open')).toBeNull()
		expect(container.querySelector('nav[aria-label="会话"]')).toBe(nav)
		expect(container.textContent).toContain('选择一个会话')
		await act(async () => root.unmount())
	})

	it('marks the open conversation read up to its newest message, then reloads the list', async () => {
		const { root } = await draw('/messages/c1')
		expect(posts).toContainEqual({
			path: '/api/forum/ext/forum-messages/read',
			body: { conversationId: 'c1', seq: 2 },
		})
		// The conversation told the list around it to reload, which the live connection serves.
		expect(posts.some((post) => post.path.endsWith('/forum-messages/list'))).toBe(true)
		await act(async () => root.unmount())
	})

	it('settles the conversation’s notification when it marks the conversation read, if the inbox runs', async () => {
		running = ['forum-messages', 'forum-notifications']
		const { root } = await draw('/messages/c1')
		expect(posts).toContainEqual({
			path: '/api/forum/ext/forum-notifications/mark-read-path',
			body: { path: '/messages/c1' },
		})
		await act(async () => root.unmount())
	})

	it('leaves the notification inbox alone while it is stopped', async () => {
		running = ['forum-messages']
		const { root } = await draw('/messages/c1')
		expect(posts.some((post) => post.path.includes('forum-notifications'))).toBe(false)
		await act(async () => root.unmount())
	})

	it('sends a message through the plugin and shows it at once', async () => {
		const { root } = await draw('/messages/c1')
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
		await act(async () => root.unmount())
	})

	it('offers a group chat its members, and starting a chat opens a dialog', async () => {
		const { root } = await draw('/messages')
		await act(async () => {
			button('发起聊天')?.click()
		})
		expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('发起聊天')
		expect(document.body.querySelector('input[aria-label="添加成员"]')).not.toBeNull()
		await act(async () => root.unmount())
	})

	it('shows a visitor the sign-in prompt, and no conversation', async () => {
		viewer = null
		const { root } = await draw('/messages/c1')
		expect(container.textContent).toContain('请先登录')
		expect(container.querySelector('a[href^="/login?returnTo=%2Fmessages"]')).not.toBeNull()
		expect(container.querySelector('textarea')).toBeNull()
		await act(async () => root.unmount())
	})
})

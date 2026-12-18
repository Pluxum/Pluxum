// The moderation page now served from `@pluxum/moderation/web`: the route table, the loader
// against the host's in-process API (who may see what), and the page with its resolve actions.
import type { ModerationLogDto, ModerationReportDto, UserDto } from '@pluxum/domain'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'
import {
	buildModerationHref,
	formatModerationLogAction,
	parseModerationUrl,
	resolveReportTargetHref,
} from '../../../plugins/moderation/src/web/moderation/moderation-page'
import { createI18n } from '../app/lib/i18n'
import { failureOf, matchedIds, renderPage, runPage, statusOf } from './fixtures/page-harness'

const staff: UserDto = { id: 'u1', handle: 'ann', displayName: 'Ann' }
const bob: UserDto = { id: 'u2', handle: 'bob', displayName: 'Bob' }

let running: string[] = []
let viewer: UserDto | null = staff
let permissions: string[] = ['moderation.reports']
let queueStatus = 200
const apiCalls: string[] = []
const posts: Array<{ path: string; body: unknown; status?: number }> = []
let resolveFails = false

function report(id: string, status: ModerationReportDto['status']): ModerationReportDto {
	return {
		id,
		targetType: 'post',
		targetId: `p-${id}`,
		threadId: 'thread-1',
		postId: `p-${id}`,
		reason: `Reason ${id}`,
		status,
		reporter: bob,
		targetAuthor: staff,
		resolutionNote: null,
		resolvedBy: null,
		resolvedAt: null,
		createdAt: '2026-12-01T00:00:00.000Z',
	}
}

function log(id: string): ModerationLogDto {
	return {
		id,
		actor: staff,
		action: 'report.resolved',
		targetType: 'report',
		targetId: `abcdef12-${id}`,
		targetUser: null,
		detail: `Detail ${id}`,
		createdAt: '2026-12-01T00:00:00.000Z',
	}
}

function metaBody() {
	return {
		uiSlots: running.map((extId) => ({ slot: 'post.actions', extId })),
		extensions: running,
		viewer: { user: viewer, roles: [], permissions },
		auth: { loginAvailable: true, provider: true, providerLabel: null, password: false },
	}
}

function installFakeApi() {
	setInProcessApiFetch((request) => {
		const url = new URL(request.url)
		apiCalls.push(`${url.pathname}${url.search}`)
		if (url.pathname === '/api/forum/meta') return Promise.resolve(Response.json(metaBody()))
		if (url.pathname === '/api/forum/ext/forum-moderation/queue') {
			if (queueStatus !== 200) {
				return Promise.resolve(
					Response.json({ error: { code: 'forbidden', message: 'no' } }, { status: queueStatus }),
				)
			}
			const status = url.searchParams.get('status') ?? 'open'
			return Promise.resolve(
				Response.json({
					items: [report('r1', status === 'resolved' || status === 'dismissed' ? status : 'open')],
					page: Number(url.searchParams.get('page') ?? '1'),
					pageSize: 20,
					total: 1,
					openCount: 1,
				}),
			)
		}
		if (url.pathname === '/api/forum/ext/forum-moderation/logs') {
			return Promise.resolve(Response.json({ items: [log('l1')], page: 1, pageSize: 20, total: 1 }))
		}
		return Promise.resolve(
			Response.json({ error: { code: 'not_found', message: 'missing' } }, { status: 404 }),
		)
	})
}

beforeAll(loadWebPlugins)

beforeEach(() => {
	running = ['forum-moderation']
	viewer = staff
	permissions = ['moderation.reports']
	queueStatus = 200
	resolveFails = false
	apiCalls.length = 0
	posts.length = 0
	installFakeApi()
})

const at = (query: string) => parseModerationUrl(new URL(`http://x/moderation${query}`))

describe('moderation web entry', () => {
	it('serves /moderation as a page with the nav, beside its slots', () => {
		const spec = webPluginSpec('forum-moderation')
		expect(typeof spec?.slots?.['post.actions']).toBe('function')
		expect(spec?.pages?.[0]).toMatchObject({ path: '/moderation', nav: true })
		expect(spec?.pages?.[0]?.list).toBeUndefined()
	})

	it('is mounted through the plugin page routes, not a core route', () => {
		expect(matchedIds('/moderation')).toEqual(['routes/forum-stage', 'routes/plugin-page-1'])
	})

	it('parses and builds the tab, status and page of its URLs', () => {
		expect(at('')).toEqual({ tab: 'queue', status: 'open', page: 1 })
		expect(at('?tab=logs&page=3')).toEqual({ tab: 'logs', status: 'open', page: 3 })
		expect(at('?status=dismissed&page=x')).toEqual({ tab: 'queue', status: 'dismissed', page: 1 })
		expect(at('?status=bogus').status).toBe('open')
		expect(buildModerationHref('queue')).toBe('/moderation')
		expect(buildModerationHref('queue', 'all')).toBe('/moderation?status=all')
		expect(buildModerationHref('logs', 'all')).toBe('/moderation?tab=logs')
		expect(resolveReportTargetHref({ threadId: 't', postId: 'p' })).toBe('/t/t/p')
		expect(resolveReportTargetHref({ threadId: 't', postId: null })).toBe('/t/t')
		expect(formatModerationLogAction(createI18n(), 'unknown.code')).toEqual({
			label: 'unknown.code',
			tone: 'neutral',
		})
	})
})

describe('moderation page loader', () => {
	it('reads the open queue for staff, titled 审核队列', async () => {
		const result = await runPage('/moderation')
		expect(result).toMatchObject({
			extId: 'forum-moderation',
			title: '审核队列',
			data: { access: 'staff', tab: 'queue', status: 'open', logs: null },
			stage: { layer: 'page', nav: true },
		})
		expect(result.data).toMatchObject({ queue: { total: 1, openCount: 1 } })
		expect(apiCalls).toContain('/api/forum/ext/forum-moderation/queue')
	})

	it('reads a status of the queue and a later page', async () => {
		await runPage('/moderation?status=resolved&page=2')
		expect(apiCalls).toContain('/api/forum/ext/forum-moderation/queue?status=resolved&page=2')
	})

	it('reads the log on its tab', async () => {
		const result = await runPage('/moderation?tab=logs&page=2')
		expect(result.data).toMatchObject({ access: 'staff', tab: 'logs', queue: null })
		expect(result.data).toMatchObject({ logs: { total: 1 } })
		expect(apiCalls).toContain('/api/forum/ext/forum-moderation/logs?page=2')
	})

	it('turns away a visitor and a member without moderation.reports, calling no plugin action', async () => {
		viewer = null
		expect((await runPage('/moderation')).data).toMatchObject({ access: 'signed-out' })
		viewer = staff
		permissions = []
		expect((await runPage('/moderation')).data).toMatchObject({ access: 'denied', queue: null })
		expect(apiCalls.some((call) => call.includes('/forum-moderation/'))).toBe(false)
	})

	it('treats a 403 of the plugin as denied, and answers 404 while stopped', async () => {
		queueStatus = 403
		expect((await runPage('/moderation')).data).toMatchObject({ access: 'denied' })
		running = []
		expect(statusOf(await failureOf(runPage('/moderation')))).toBe(404)
	})
})

describe('moderation page component', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
			const body: unknown =
				init?.body === undefined
					? null
					: JSON.parse(typeof init.body === 'string' ? init.body : 'null')
			const status = resolveFails ? 403 : 200
			posts.push({ path: input, body, status })
			return Promise.resolve(
				resolveFails
					? Response.json({ error: { code: 'forbidden', message: 'Not allowed' } }, { status })
					: Response.json({ ok: true }),
			)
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

	it('shows the queue with its tabs and the report', async () => {
		const { root } = await draw('/moderation')
		expect(container.textContent).toContain('举报队列(1)')
		expect(container.textContent).toContain('Reason r1')
		expect(container.textContent).toContain('待处理')
		const hrefs = [...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))
		expect(hrefs).toContain('/moderation?tab=logs')
		expect(hrefs).toContain('/moderation?status=all')
		expect(hrefs).toContain('/t/thread-1/p-r1')
		await act(async () => root.unmount())
	})

	it('shows the log on its tab', async () => {
		const { root } = await draw('/moderation?tab=logs')
		expect(container.textContent).toContain('处理举报')
		expect(container.textContent).toContain('Detail l1')
		await act(async () => root.unmount())
	})

	it('dismisses a report with its note through the plugin action', async () => {
		const { root } = await draw('/moderation')
		const note = container.querySelector<HTMLInputElement>('input[name="note"]')
		await act(async () => {
			// React tracks the value itself: set it through the prototype, then tell it.
			if (note !== null) {
				Reflect.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
					note,
					'  spam  ',
				)
				note.dispatchEvent(new Event('input', { bubbles: true }))
			}
		})
		await act(async () => {
			button('驳回')?.click()
		})
		expect(posts).toEqual([
			{
				path: '/api/forum/ext/forum-moderation/resolve',
				body: { reportId: 'r1', decision: 'dismissed', deleteTarget: false, note: 'spam' },
				status: 200,
			},
		])
		// The page reloads the queue afterwards.
		expect(apiCalls.filter((call) => call.includes('/forum-moderation/queue')).length).toBe(2)
		await act(async () => root.unmount())
	})

	it('marks a report resolved without a note', async () => {
		const { root } = await draw('/moderation')
		await act(async () => {
			button('标记已处理')?.click()
		})
		expect(posts[0]?.body).toEqual({ reportId: 'r1', decision: 'resolved', deleteTarget: false })
		await act(async () => root.unmount())
	})

	it('asks first, then resolves and deletes the target', async () => {
		const { root } = await draw('/moderation')
		await act(async () => {
			button('处理并删除内容')?.click()
		})
		expect(posts).toEqual([])
		expect(document.body.textContent).toContain('确认处理并删除内容？')
		await act(async () => {
			const confirm = [
				...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
			]
			confirm.find((candidate) => candidate.textContent === '删除内容')?.click()
		})
		expect(posts[0]?.body).toEqual({ reportId: 'r1', decision: 'resolved', deleteTarget: true })
		await act(async () => root.unmount())
	})

	it('shows the API failure in the report card', async () => {
		resolveFails = true
		const { root } = await draw('/moderation')
		await act(async () => {
			button('驳回')?.click()
		})
		expect(container.textContent).toContain('Not allowed')
		await act(async () => root.unmount())
	})

	it('turns away a visitor and a member without access in the page', async () => {
		viewer = null
		let view = await draw('/moderation')
		expect(container.textContent).toContain('请先登录')
		expect(
			container.querySelector('a[href^="/api/forum/auth/login?returnTo=%2Fmoderation"]'),
		).not.toBeNull()
		await act(async () => view.root.unmount())
		viewer = staff
		permissions = []
		view = await draw('/moderation')
		expect(container.textContent).toContain('没有权限访问审核队列')
		await act(async () => view.root.unmount())
	})
})

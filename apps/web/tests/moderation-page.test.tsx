// The moderation page now served from `@pluxum/moderation/web`: the route table, the loader
// against the host's in-process API (who may see what), and the page with its resolve actions.
import type { ModerationLogDto, ModerationReportStatus, UserDto } from '@pluxum/domain'
import type { ModerationReportItem } from '../../../plugins/moderation/src/index'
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
let queueItems: ModerationReportItem[] | null = null
const apiCalls: string[] = []
const posts: Array<{ path: string; body: unknown; status?: number }> = []
let resolveFails = false
/** A report that is no longer in the queue. */
let settled: ModerationReportItem | null = null

function report(id: string, status: ModerationReportStatus): ModerationReportItem {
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
		target: {
			title: 'Reported thread',
			excerpt: 'Reported body',
			floor: 2,
			opening: false,
			replyCount: 0,
			otherOpenReports: 0,
		},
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
			const items = queueItems ?? [
				report('r1', status === 'resolved' || status === 'dismissed' ? status : 'open'),
			]
			return Promise.resolve(
				Response.json({
					items,
					page: Number(url.searchParams.get('page') ?? '1'),
					pageSize: 20,
					total: items.length,
					openCount: items.filter((item) => item.status === 'open').length,
				}),
			)
		}
		if (url.pathname === '/api/forum/ext/forum-moderation/get') {
			const id = url.searchParams.get('reportId') ?? ''
			const item = queueItems?.find((entry) => entry.id === id) ?? settled
			if (item?.id === id) return Promise.resolve(Response.json(item))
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
	queueItems = null
	resolveFails = false
	settled = null
	apiCalls.length = 0
	posts.length = 0
	installFakeApi()
})

const at = (query: string) => parseModerationUrl(new URL(`http://x/moderation${query}`))

describe('moderation web entry & URL helpers', () => {
	it('registers /moderation through plugin page routes and parses/builds URLs', () => {
		const spec = webPluginSpec('forum-moderation')
		expect(typeof spec?.slots?.['post.actions']).toBe('function')
		expect(spec?.pages?.[0]).toMatchObject({ path: '/moderation', nav: true, aside: true })
		expect(spec?.pages?.[0]?.list).toBeUndefined()
		expect(matchedIds('/moderation')).toEqual(['routes/forum-stage', 'routes/plugin-page-1'])

		expect(matchedIds('/moderation/r/r1')).toEqual(['routes/forum-stage', 'routes/plugin-page-3'])

		expect(at('')).toEqual({ tab: 'queue', status: 'open', page: 1 })
		expect(at('?tab=logs&page=3')).toEqual({ tab: 'logs', status: 'open', page: 3 })
		expect(at('?status=dismissed&page=x')).toEqual({ tab: 'queue', status: 'dismissed', page: 1 })
		expect(at('?status=bogus').status).toBe('open')
		expect(buildModerationHref('queue')).toBe('/moderation')
		expect(buildModerationHref('queue', 'all')).toBe('/moderation?status=all')
		expect(buildModerationHref('queue', 'all', 2)).toBe('/moderation?status=all&page=2')
		expect(buildModerationHref('logs')).toBe('/moderation?tab=logs')
		expect(buildModerationHref('logs', 'all', 2)).toBe('/moderation?tab=logs&status=all&qpage=2')
		expect(resolveReportTargetHref({ threadId: 't', postId: 'p' })).toBe('/t/t/p')
		expect(resolveReportTargetHref({ threadId: 't', postId: null })).toBe('/t/t')
		expect(resolveReportTargetHref({ threadId: null, postId: null })).toBeNull()
		expect(formatModerationLogAction(createI18n(), 'unknown.code')).toEqual({
			label: 'unknown.code',
			tone: 'neutral',
		})
	})
})

describe('moderation page loader', () => {
	it('loads queue tabs, statuses, pagination, and logs for staff', async () => {
		const queue = await runPage('/moderation')
		expect(queue).toMatchObject({
			extId: 'forum-moderation',
			title: '审核队列',
			data: { access: 'staff', tab: 'queue', status: 'open', logs: null, queue: { total: 1 } },
			stage: { layer: 'page', nav: true },
		})
		await runPage('/moderation?status=resolved&page=2')
		expect(apiCalls).toContain('/api/forum/ext/forum-moderation/queue?status=resolved&page=2')

		const logs = await runPage('/moderation?tab=logs&page=2&status=all&qpage=3')
		expect(logs.data).toMatchObject({
			access: 'staff',
			tab: 'logs',
			status: 'all',
			queue: { total: 1, page: 3 },
			logs: { total: 1 },
		})
		expect(apiCalls).toContain('/api/forum/ext/forum-moderation/logs?page=2')
		expect(apiCalls).toContain('/api/forum/ext/forum-moderation/queue?status=all&page=3')
	})

	it('gates unauthorized users, handles 403, and returns 404 while stopped', async () => {
		viewer = null
		expect((await runPage('/moderation')).data).toMatchObject({ access: 'signed-out' })
		viewer = staff
		permissions = []
		expect((await runPage('/moderation')).data).toMatchObject({ access: 'denied', queue: null })
		expect(apiCalls.some((call) => call.includes('/forum-moderation/'))).toBe(false)

		permissions = ['moderation.reports']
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

	it('shows the queue, and the log beside it', async () => {
		const queue = await draw('/moderation')
		expect(container.textContent).toContain('举报队列1')
		expect(container.textContent).toContain('Reason r1')
		const hrefs = [...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))
		expect(hrefs).toContain('/moderation?tab=logs')
		expect(hrefs).toContain('/moderation?status=all')
		expect(hrefs).toContain('/t/thread-1/p-r1')
		await act(async () => queue.root.unmount())

		const logs = await draw('/moderation')
		const side = container.querySelector('[data-side-pane]')
		await act(async () => logs.router.navigate('/moderation?tab=logs'))
		const main = container.querySelector('[data-page-pane]')
		expect(main?.textContent).toContain('处理举报')
		expect(main?.textContent).toContain('Detail l1')
		// The column is the same one, with the queue still in it and nothing of it open.
		expect(container.querySelector('[data-side-pane]')).toBe(side)
		expect(side?.textContent).toContain('Reason r1')
		expect(side?.querySelector('nav[aria-label="审核视图"] a[aria-current]')?.textContent).toBe(
			'审核日志',
		)
		expect(side?.querySelector('a[aria-current="page"]')).toBeNull()
		await act(async () => logs.root.unmount())
	})

	it('dismisses, resolves, confirms delete, and surfaces API failures', async () => {
		let view = await draw('/moderation')
		const note = container.querySelector<HTMLInputElement>('input[name="note"]')
		await act(async () => {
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
		expect(posts[0]).toEqual({
			path: '/api/forum/ext/forum-moderation/resolve',
			body: { reportId: 'r1', decision: 'dismissed', deleteTarget: false, note: 'spam' },
			status: 200,
		})
		expect(apiCalls.filter((call) => call.includes('/forum-moderation/queue')).length).toBe(2)
		await act(async () => view.root.unmount())

		posts.length = 0
		view = await draw('/moderation')
		await act(async () => {
			button('标记已处理')?.click()
		})
		expect(posts[0]?.body).toEqual({ reportId: 'r1', decision: 'resolved', deleteTarget: false })
		await act(async () => view.root.unmount())

		posts.length = 0
		view = await draw('/moderation')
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
		await act(async () => view.root.unmount())

		resolveFails = true
		view = await draw('/moderation')
		await act(async () => {
			button('驳回')?.click()
		})
		expect(container.textContent).toContain('Not allowed')
		await act(async () => view.root.unmount())
	})

	it('opens a report beside the queue and moves on to the next one once it is settled', async () => {
		queueItems = [report('r1', 'open'), report('r2', 'open'), report('r3', 'open')]
		const { root, router } = await draw('/moderation')
		const open = () => container.querySelector('[data-page-pane]')?.textContent
		const listed = () => [
			...container.querySelectorAll<HTMLAnchorElement>(
				'[data-side-pane] a[href^="/moderation/r/"]',
			),
		]
		expect(listed().map((link) => link.getAttribute('href'))).toEqual([
			'/moderation/r/r1',
			'/moderation/r/r2',
			'/moderation/r/r3',
		])
		// Nothing picked: the first one fills the pane.
		expect(open()).toContain('Reason r1')

		await act(async () => {
			await router.navigate('/moderation/r/r2')
		})
		expect(open()).toContain('Reason r2')
		expect(
			container.querySelector('[data-side-pane] a[aria-current="page"]')?.getAttribute('href'),
		).toBe('/moderation/r/r2')
		await act(async () => {
			button('标记已处理')?.click()
		})
		expect(posts[0]?.body).toMatchObject({ reportId: 'r2', decision: 'resolved' })
		expect(router.state.location.pathname).toBe('/moderation/r/r3')

		// The last one hands over to the one before it.
		await act(async () => {
			button('标记已处理')?.click()
		})
		expect(router.state.location.pathname).toBe('/moderation/r/r2')
		await act(async () => root.unmount())
	})

	it('stays on a settled report that is not in the open queue, and is 404 for an unknown one', async () => {
		settled = report('r9', 'dismissed')
		const { root, router } = await draw('/moderation/r/r9')
		expect(container.querySelector('[data-page-pane]')?.textContent).toContain('Reason r9')
		await act(async () => {
			button('重新')?.click()
		})
		expect(router.state.location.pathname).toBe('/moderation/r/r9')
		await act(async () => root.unmount())
		expect(statusOf(await failureOf(runPage('/moderation/r/nope')))).toBe(404)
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

	it('renders a private message report with only the single reported excerpt and without delete or target links', async () => {
		queueItems = [
			{
				id: 'dm-r1',
				targetType: 'message',
				targetId: 'm-1',
				threadId: null,
				postId: null,
				reason: '私信骚扰',
				status: 'open',
				reporter: bob,
				targetAuthor: staff,
				resolutionNote: null,
				resolvedBy: null,
				resolvedAt: null,
				createdAt: '2026-12-01T00:00:00.000Z',
				target: {
					title: null,
					excerpt: '仅此一条私信正文',
					floor: null,
					opening: false,
					replyCount: 0,
					otherOpenReports: 0,
				},
			},
		]
		const view = await draw('/moderation')
		expect(container.textContent).toContain('私信举报')
		expect(container.textContent).toContain('被举报的私信内容')
		expect(container.textContent).toContain('仅此一条私信正文')
		expect(container.textContent).not.toContain('查看目标')
		expect(container.textContent).not.toContain('处理并删除内容')
		expect(container.textContent).toContain('驳回')
		expect(container.textContent).toContain('标记已处理')
		await act(async () => view.root.unmount())
	})
})

// The slots of @pluxum/{presence,weather,forks}/web, drawn through the host bridge with the forum
// API stubbed: the live bar, the weather of categories (and the stage's category list it reads)
// and the banners that link a fork to its source.
import { I18nProvider } from '@lingui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PostDto, ThreadDto, UserDto, ViewerCategoryDto } from '@pluxum/domain'
import { webPlugins as forksPlugins } from '@pluxum/forks/web'
import { webPlugins as presencePlugins } from '@pluxum/presence/web'
import { WebHostProvider, type WebPluginSpec } from '@pluxum/sdk/web'
import { webPlugins as weatherPlugins } from '@pluxum/weather/web'
import { act, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'

const ann: UserDto = { id: 'u1', handle: 'ann', displayName: 'Ann' }

const specs: Readonly<Record<string, WebPluginSpec>> = {
	...forksPlugins,
	...presencePlugins,
	...weatherPlugins,
}

/** A slot component by extension and slot; the test states the props the slot hands it. */
function component<Props extends object>(extId: string, slot: string): ComponentType<Props> {
	const found = specs[extId]?.slots?.[slot]
	if (typeof found !== 'function') throw new Error(`${extId} has no ${slot} component`)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- spec slots are untyped; each call names its slot's props
	return found as ComponentType<Props>
}

function category(id: string, kind: ViewerCategoryDto['kind'], createThread: boolean) {
	return {
		id,
		slug: `slug-${id}`,
		name: `Board ${id}`,
		description: '',
		position: 0,
		kind,
		threadCount: 0,
		postCount: 0,
		can: { createThread, reply: true },
	} satisfies ViewerCategoryDto
}

function threadWith(ext: ThreadDto['ext']): ThreadDto {
	return {
		id: 'thread-1',
		number: 1,
		slug: '',
		ref: '1',
		categoryId: 'c1',
		kind: 'topic',
		title: 'Thread 1',
		author: ann,
		createdAt: '2026-12-01T00:00:00.000Z',
		lastPostAt: '2026-12-02T00:00:00.000Z',
		replyCount: 2,
		pinned: false,
		locked: false,
		ext,
	}
}

function postWith(number: number, ext: PostDto['ext']): PostDto {
	return {
		id: `post-${number}`,
		threadId: 'thread-1',
		number,
		parentId: null,
		replyTo: null,
		author: ann,
		body: 'text',
		bodyHtml: '<p>text</p>',
		bodyFormat: 'markdown',
		createdAt: '2026-12-01T00:00:00.000Z',
		editedAt: null,
		deleted: false,
		can: { edit: false, delete: false },
		ext,
	}
}

describe('presence, weather and forks slots', () => {
	let container: HTMLDivElement
	const calls: string[] = []
	let answers: Record<string, unknown> = {}

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		calls.length = 0
		answers = {}
		let states = 0
		vi.stubGlobal('fetch', (input: string) => {
			const url = new URL(input, 'http://localhost')
			calls.push(url.pathname)
			if (url.pathname === '/api/forum/ext/forum-presence/state') {
				// The first answer is immediate; the next ones wait, as a long poll does.
				states += 1
				if (states > 1) return new Promise<Response>(() => undefined)
			}
			const answer = answers[url.pathname]
			return Promise.resolve(
				answer === undefined ? Response.json(null, { status: 404 }) : Response.json(answer),
			)
		})
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		container.remove()
	})

	async function render(node: ReactNode, categories: readonly ViewerCategoryDto[] = []) {
		const router = createMemoryRouter(
			[
				{
					id: 'root',
					path: '/',
					loader: () => ({ meta: { viewer: { user: ann }, extensions: [], uiSlots: [] } }),
					Component: Outlet,
					children: [
						{
							id: 'routes/forum-stage',
							path: 'c',
							loader: () => ({ categories }),
							Component: () => node,
						},
					],
				},
			],
			{ initialEntries: ['/c'] },
		)
		const root = createRoot(container)
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<QueryClientProvider client={new QueryClient()}>
						<WebHostProvider bridge={webHostBridge}>
							<RouterProvider router={router} />
						</WebHostProvider>
					</QueryClientProvider>
				</I18nProvider>,
			)
		})
		// Let the stubbed requests and the queries they feed finish.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 30))
		})
		return root
	}

	it('registers each extension with its slots', () => {
		expect(Object.keys(specs['forum-presence']?.slots ?? {}).toSorted()).toEqual([
			'thread.header',
			'thread.view',
		])
		expect(Object.keys(specs['forum-weather']?.slots ?? {}).toSorted()).toEqual([
			'category.badges',
			'category.header',
			'home.sidebar',
		])
		expect(Object.keys(specs['forum-forks']?.slots ?? {}).toSorted()).toEqual([
			'post.actions',
			'post.before',
			'post.footer',
		])
	})

	it('presence: the bar shows who is reading and who else is typing', async () => {
		answers['/api/forum/ext/forum-presence/state'] = {
			viewers: 3,
			version: 1,
			typers: [
				{ userId: 'u1', handle: 'ann', displayName: 'Ann' },
				{ userId: 'u2', handle: 'bob', displayName: 'Bob' },
			],
		}
		const Header = component<{ thread: ThreadDto }>('forum-presence', 'thread.header')
		const root = await render(<Header thread={threadWith({})} />)
		const bar = container.querySelector('[role="status"]')
		expect(bar?.textContent).toContain('3 人正在看')
		// The viewer's own typing is not shown to them.
		expect(bar?.textContent).toContain('Bob')
		expect(bar?.textContent).not.toContain('Ann')
		await act(async () => root.unmount())
	})

	it('weather: a badge and a header for a category with weather, a summary over the stage list', async () => {
		answers['/api/forum/ext/forum-weather/all'] = {
			items: [
				{ categoryId: 'c1', level: 'hot', last24h: 40, dailyAverage: 10 },
				{ categoryId: 'c2', level: 'quiet', last24h: 0, dailyAverage: null },
			],
		}
		const Badge = component<{ categoryId: string }>('forum-weather', 'category.badges')
		const Summary = component<object>('forum-weather', 'home.sidebar')
		const root = await render(
			<>
				<Badge categoryId="c1" />
				<Badge categoryId="nope" />
				<Summary />
			</>,
			[category('c1', 'board', true), category('c2', 'board', true)],
		)
		const badges = container.querySelectorAll('[role="img"]')
		expect(badges.length).toBeGreaterThanOrEqual(1)
		expect(badges[0]?.getAttribute('aria-label')).toBe('热闹')
		expect(badges[0]?.getAttribute('title')).toBe('热闹，24 小时 40 帖，日均 10 帖')
		// The summary lists the busy board only, linked to its page.
		expect(container.textContent).toContain('版块天气')
		const links = [...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))
		expect(links).toEqual(['/c/slug-c1'])
		await act(async () => root.unmount())
	})

	it('forks: the source banner above the opening post and the forks under a floor', async () => {
		const link = {
			threadId: 't9',
			threadRef: '9',
			title: 'Branch off',
			categorySlug: 'general',
		}
		const Banner = component<{ post: PostDto; thread: ThreadDto }>('forum-forks', 'post.before')
		const Footer = component<{ post: PostDto }>('forum-forks', 'post.footer')
		const forked = threadWith({ 'forum-forks': { forkedFrom: { ...link, postNumber: 4 } } })
		const root = await render(
			<>
				<ul>
					<Banner post={postWith(1, {})} thread={forked} />
					<Banner post={postWith(2, {})} thread={forked} />
					<Banner post={postWith(1, {})} thread={threadWith({})} />
				</ul>
				<Footer post={postWith(3, { 'forum-forks': { forkedTo: [link] } })} />
				<Footer post={postWith(4, {})} />
			</>,
		)
		const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))
		expect(hrefs).toEqual(['/c/general/t/9?floor=4', '/c/general/t/9'])
		expect(container.textContent).toContain('分叉自')
		expect(container.textContent).toContain('分叉主题：')
		await act(async () => root.unmount())
	})

	it('forks: offers no menu item outside a thread or without a board to write in', async () => {
		const Action = component<{ post: PostDto; setMenuItems: (items: readonly unknown[]) => void }>(
			'forum-forks',
			'post.actions',
		)
		const items: unknown[][] = []
		const root = await render(
			<Action post={postWith(2, {})} setMenuItems={(next) => items.push([...next])} />,
			[category('c1', 'board', false), category('c2', 'stream', true)],
		)
		// No thread on screen and no writable board: the menu item list is empty.
		expect(items.at(-1)).toEqual([])
		await act(async () => root.unmount())
	})
})

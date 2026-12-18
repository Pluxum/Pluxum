// The quotes plugin served from its package: the forward menu item, the quoted-by sidebar and the
// cards that replace a lone thread link, through the host's preview cache and comment box.
import { I18nProvider } from '@lingui/react'
import type { PostDto, ThreadDetailDto, ThreadDto } from '@pluxum/domain'
import { WebHostProvider } from '@pluxum/sdk/web'
import type { MenuItem } from '@pluxum/ui'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { ThreadContext } from '../app/lib/thread-context'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'

beforeAll(loadWebPlugins)

function slotOf(name: string) {
	const raw = webPluginSpec('forum-quotes')?.slots?.[name]
	if (typeof raw !== 'function') throw new Error(`forum-quotes serves no ${name}`)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above; the props are the slot's own
	return raw as React.ComponentType<Record<string, unknown>>
}

const ANN = { id: 'u1', handle: 'ann', displayName: 'Ann' }

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields these components read
const THREAD = {
	id: 't1',
	ref: '1001-hello',
	kind: 'topic',
	title: 'Hello',
	author: ANN,
	ext: { 'forum-quotes': { quotedBy: 0 } },
} as unknown as ThreadDto

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields these components read
const POST = { id: 'p1', number: 2, deleted: false, ext: {}, author: ANN } as unknown as PostDto

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin reads none of it
const CAN = { moderate: false } as unknown as ThreadDetailDto['can']

const ON_SCREEN = { thread: THREAD, can: CAN }

function metaOf(postNote: boolean) {
	return {
		uiSlots: [],
		limits: { noteBodyMax: 500 },
		viewer: { user: ANN, roles: [], permissions: [], can: { postNote } },
	}
}

describe('forum-quotes web entry', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => {
		container.remove()
		vi.unstubAllGlobals()
	})

	async function render(meta: unknown, node: React.ReactNode, withThread = true) {
		const router = createMemoryRouter(
			[{ id: 'root', path: '/', loader: () => ({ meta }), Component: () => node }],
			{ initialEntries: ['/'] },
		)
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
		const root = createRoot(container)
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<WebHostProvider bridge={webHostBridge}>
						<QueryClientProvider client={client}>
							<ThreadContext.Provider value={withThread ? ON_SCREEN : null}>
								<RouterProvider router={router} />
							</ThreadContext.Provider>
						</QueryClientProvider>
					</WebHostProvider>
				</I18nProvider>,
			)
		})
		return root
	}

	it('serves its three slots', () => {
		const slots = webPluginSpec('forum-quotes')?.slots ?? {}
		expect(Object.keys(slots).toSorted()).toEqual(['post.actions', 'post.embeds', 'thread.sidebar'])
	})

	it('offers 「转发」 to members who may post notes, in a thread', async () => {
		const Forward = slotOf('post.actions')
		const seen: Array<readonly MenuItem[]> = []
		const setMenuItems = (items: readonly MenuItem[]) => seen.push(items)
		const allowed = await render(metaOf(true), <Forward post={POST} setMenuItems={setMenuItems} />)
		expect(seen.at(-1)?.map((item) => item.label)).toEqual(['转发'])
		await act(async () => allowed.unmount())

		seen.length = 0
		const denied = await render(metaOf(false), <Forward post={POST} setMenuItems={setMenuItems} />)
		expect(seen.at(-1)).toEqual([])
		await act(async () => denied.unmount())

		seen.length = 0
		const outside = await render(
			metaOf(true),
			<Forward post={POST} setMenuItems={setMenuItems} />,
			false,
		)
		expect(seen.at(-1)).toEqual([])
		await act(async () => outside.unmount())
	})

	it('lists the posts that quote a thread, and nothing while none does', async () => {
		const Sidebar = slotOf('thread.sidebar')
		const fetchMock = vi.fn<() => Promise<Response>>(async () =>
			Response.json({
				items: [
					{
						postId: 'p9',
						threadRef: '1002-other',
						threadKind: 'topic',
						threadTitle: 'Other topic',
						floor: 4,
						author: { displayName: 'Bob' },
						excerpt: 'quotes it',
					},
					{ nonsense: true },
				],
			}),
		)
		vi.stubGlobal('fetch', fetchMock)

		const none = await render(null, <Sidebar thread={THREAD} />)
		expect(container.textContent).toBe('')
		expect(fetchMock).not.toHaveBeenCalled()
		await act(async () => none.unmount())

		const quoted = { ...THREAD, ext: { 'forum-quotes': { quotedBy: 1 } } }
		const some = await render(null, <Sidebar thread={quoted} />)
		await act(async () => new Promise((resolve) => setTimeout(resolve, 30)))
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/forum/ext/forum-quotes/quoted-by?threadId=t1',
			expect.anything(),
		)
		expect(container.textContent).toContain('Other topic')
		expect(container.textContent).toContain('Bob')
		expect(container.querySelectorAll('li')).toHaveLength(1)
		await act(async () => some.unmount())
	})

	it('turns a lone link to a thread into its card once the preview loads', async () => {
		const Cards = slotOf('post.embeds')
		const detail = {
			thread: { kind: 'topic', title: 'Hello', replyCount: 3, author: { displayName: 'Ann' } },
			category: { kind: 'category', name: 'General' },
			posts: { items: [{ bodyHtml: '<p>The opening words</p>' }] },
		}
		const fetchMock = vi.fn<() => Promise<Response>>(async () => Response.json(detail))
		vi.stubGlobal('fetch', fetchMock)
		const body = document.createElement('div')
		body.className = 'post-body'
		body.innerHTML = `<p><a href="${window.location.origin}/t/1001-hello">Hello</a></p><p>plain <a href="/t/2">text</a> link</p>`
		document.body.append(body)

		const root = await render(null, <Cards meta={null} />)
		await act(async () => new Promise((resolve) => setTimeout(resolve, 30)))
		expect(body.querySelectorAll('a[data-quote-card]')).toHaveLength(1)
		expect(body.textContent).toContain('The opening words')
		expect(body.textContent).toContain('General')
		expect(fetchMock).toHaveBeenCalledTimes(1)
		await act(async () => root.unmount())
		body.remove()
	})
})

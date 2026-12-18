// The slot components of `@pluxum/posts/web` that came out of slots/forum-{revive,reads,outline,
// solved}: registered per extension ID and drawn through the host bridge.
import { I18nProvider } from '@lingui/react'
import type { PostDto, ThreadDto, UserDto } from '@pluxum/domain'
import { webPlugins } from '@pluxum/posts/web'
import { WebHostProvider, type WebPluginSpec } from '@pluxum/sdk/web'
import { act, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'

const ann: UserDto = { id: 'u1', handle: 'ann', displayName: 'Ann' }

function threadWith(ext: ThreadDto['ext']): ThreadDto {
	return {
		id: 'thread-1',
		number: 1,
		slug: '',
		ref: '1',
		categoryId: 'cat-1',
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

const specs: Readonly<Record<string, WebPluginSpec>> = webPlugins

/** A slot component by extension and slot; the test states the props the slot hands it. */
function component<Props extends object>(extId: string, slot: string): ComponentType<Props> {
	const found = specs[extId]?.slots?.[slot]
	if (typeof found !== 'function') throw new Error(`${extId} has no ${slot} component`)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- spec slots are untyped; each call names its slot's props
	return found as ComponentType<Props>
}

type ThreadProps = { thread: ThreadDto }
type PostProps = { post: PostDto; thread: ThreadDto }

describe('posts web entry: revive, reads, outline and solved', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	async function render(node: ReactNode) {
		const router = createMemoryRouter([{ id: 'root', path: '/', Component: () => node }], {
			initialEntries: ['/'],
		})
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
		return root
	}

	it('registers each extension with its slots', () => {
		expect(Object.keys(specs['forum-revive']?.slots ?? {}).toSorted()).toEqual([
			'post.before',
			'thread.badges',
		])
		expect(Object.keys(specs['forum-reads']?.slots ?? {})).toEqual(['thread.view'])
		expect(Object.keys(specs['forum-outline']?.slots ?? {})).toEqual(['thread.sidebar'])
		expect(Object.keys(specs['forum-solved']?.slots ?? {}).toSorted()).toEqual([
			'post.actions',
			'post.after',
			'post.footer',
			'thread.badges',
		])
	})

	it('revive: a badge on a woken thread, a divider above the reply, nothing otherwise', async () => {
		const Badge = component<ThreadProps>('forum-revive', 'thread.badges')
		const Divider = component<PostProps>('forum-revive', 'post.before')
		const root = await render(
			<>
				<Badge thread={threadWith({ 'forum-revive': { dormantDays: 12 } })} />
				<Badge thread={threadWith({})} />
				<ul>
					<Divider
						post={postWith(2, { 'forum-revive': { dormantDays: 12 } })}
						thread={threadWith({})}
					/>
					<Divider post={postWith(3, {})} thread={threadWith({})} />
				</ul>
			</>,
		)
		expect(container.textContent).toContain('沉睡 12 天')
		expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1)
		expect(container.querySelector('[role="separator"]')?.getAttribute('aria-label')).toBe(
			'12 天后的回复',
		)
		await act(async () => root.unmount())
	})

	it('solved: the badge, the accepted mark and the pin under the opening post', async () => {
		const Badge = component<ThreadProps>('forum-solved', 'thread.badges')
		const Mark = component<{ post: PostDto }>('forum-solved', 'post.footer')
		const Pin = component<PostProps>('forum-solved', 'post.after')
		const solved = threadWith({
			'forum-solved': {
				postId: 'post-3',
				floor: 3,
				excerpt: 'Use a join',
				author: { displayName: 'Bob' },
			},
		})
		const root = await render(
			<>
				<Badge thread={solved} />
				<Badge thread={threadWith({})} />
				<Mark post={postWith(3, { 'forum-solved': { accepted: true } })} />
				<Mark post={postWith(2, {})} />
				<ul>
					<Pin post={postWith(1, {})} thread={solved} />
					<Pin post={postWith(2, {})} thread={solved} />
				</ul>
			</>,
		)
		expect(container.textContent).toContain('已解决')
		expect(container.querySelectorAll('p')).toHaveLength(1)
		const links = container.querySelectorAll('a')
		expect(links).toHaveLength(1)
		expect(links[0]?.getAttribute('href')).toBe('/?floor=3')
		expect(links[0]?.textContent).toContain('Bob')
		expect(links[0]?.textContent).toContain('Use a join')
		await act(async () => root.unmount())
	})

	it('reads and outline draw nothing of their own while there is nothing to show', async () => {
		const Reads = component<ThreadProps & { atEnd: boolean }>('forum-reads', 'thread.view')
		const Outline = component<ThreadProps>('forum-outline', 'thread.sidebar')
		const root = await render(
			<>
				<Reads thread={threadWith({})} atEnd={false} />
				<Outline thread={threadWith({})} />
			</>,
		)
		expect(container.querySelector('nav')).toBeNull()
		await act(async () => root.unmount())
	})
})

import type { ThreadDto } from '@pluxum/domain'
import { I18nProvider } from '@lingui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import type { Card } from '../app/components/hover/hover-cards'
import { createI18n } from '../app/lib/i18n'
import { QuoteCards, QuotedBySidebar } from '../app/slots/forum-quotes/quotes'

const zh = createI18n('zh-CN')
const author = { id: 'u1', handle: 'bob', displayName: 'Bob' }

const thread = (ext: ThreadDto['ext'] = {}): ThreadDto => ({
	id: 't1',
	number: 1001,
	slug: '',
	ref: '1001',
	categoryId: 'c1',
	kind: 'topic',
	title: 'Original',
	author,
	createdAt: '2026-11-29T00:00:00.000Z',
	lastPostAt: '2026-11-29T00:00:00.000Z',
	replyCount: 2,
	pinned: false,
	locked: false,
	ext,
})

const CARD: Card = {
	kind: 'thread',
	title: 'Quoted topic',
	category: 'Talk',
	author: 'Alice',
	replies: 3,
	excerpt: 'the original words',
}

/** A query client that already holds `seed`, so nothing is fetched. */
function clientWith(seed: ReadonlyArray<readonly [readonly unknown[], unknown]>): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
	for (const [key, data] of seed) client.setQueryData(key, data)
	return client
}

const wrap = (client: QueryClient, element: ReturnType<typeof createElement>) =>
	createElement(
		QueryClientProvider,
		{ client },
		createElement(
			I18nProvider,
			{ i18n: zh },
			createElement(MemoryRouter, { initialEntries: ['/t/1001'] }, element),
		),
	)

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))

afterEach(() => {
	document.body.replaceChildren()
})

describe('forum-quotes slots', () => {
	it('lists the posts that quote a thread', () => {
		const quoted = thread({ 'forum-quotes': { quotedBy: 1 } })
		const items = [
			{
				postId: 'p9',
				threadRef: '1040',
				threadKind: 'topic',
				threadTitle: 'Elsewhere',
				floor: 2,
				author: { displayName: 'Bob' },
				excerpt: 'look at this',
			},
			{ postId: 'bad' },
		]
		const html = renderToStaticMarkup(
			wrap(
				clientWith([[['forum-quotes', 'quoted-by', 't1', 1], items.slice(0, 1)]]),
				createElement(QuotedBySidebar, { thread: quoted }),
			),
		)
		expect(html).toContain('被引用')
		expect(html).toContain('href="/t/1040/2"')
		expect(html).toContain('Elsewhere')
		expect(html).toContain('Bob · look at this')
		// A thread nobody quotes draws nothing and asks for nothing.
		expect(
			renderToStaticMarkup(
				wrap(clientWith([]), createElement(QuotedBySidebar, { thread: thread() })),
			),
		).toBe('')
	})

	it('draws a link alone in its paragraph as a card, and leaves other links alone', async () => {
		const body = document.createElement('div')
		body.className = 'post-body'
		body.innerHTML = [
			'<p><a href="/t/1040/2">Quoted topic #2</a></p>',
			'<p>see <a href="/t/1040">this</a> inline</p>',
			'<p><a href="https://elsewhere.example/t/1">away</a></p>',
		].join('')
		document.body.append(body)
		const mount = document.createElement('div')
		document.body.append(mount)
		const root = createRoot(mount)
		await act(async () => {
			root.render(
				wrap(
					clientWith([[['hover-card', 't:1040'], CARD]]),
					createElement(QuoteCards, { meta: null }),
				),
			)
			await frame()
		})
		const [alone, inline, away] = body.querySelectorAll('a')
		expect(alone?.dataset.quoteCard).toBe('')
		expect(alone?.textContent).toContain('Quoted topic')
		expect(alone?.textContent).toContain('the original words')
		expect(alone?.textContent).toContain('#2')
		// The link's own words stay for screen readers once the card shows.
		expect(alone?.querySelector('.sr-only')?.textContent).toBe('Quoted topic #2')
		expect(inline?.dataset.quoteCard).toBeUndefined()
		expect(away?.dataset.quoteCard).toBeUndefined()

		// A post that renders again gets its card back.
		await act(async () => {
			body.innerHTML = '<p><a href="/t/1040/2">Quoted topic #2</a></p>'
			await frame()
			await frame()
		})
		expect(body.querySelector('a')?.textContent).toContain('the original words')
		act(() => root.unmount())
	})
})

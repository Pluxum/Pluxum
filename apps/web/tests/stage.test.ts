import type { ShouldRevalidateFunctionArgs } from 'react-router'
import { msg } from '@lingui/core/macro'
import { describe, expect, it } from 'vitest'

import { stageShouldRevalidate } from '../app/lib/revalidate'
import {
	defineStage,
	listPathOf,
	pagePathOf,
	listShouldRevalidate,
	onlyTabChanged,
	resolveStage,
	stageDetailHref,
	type StageMatch,
} from '../app/lib/stage'

const categoryList = defineStage({ layer: 'list', nav: true, backLabel: msg`返回列表` })
const searchList = defineStage({
	layer: 'list',
	carry: ['q', 'categoryId', 'authorId', 'threadsOnly'],
	backLabel: msg`返回结果`,
})
const userList = defineStage({ layer: 'list', backLabel: msg`返回主页` })
const detail = defineStage({ layer: 'detail' })

function stageAt(href: string, chain: ReadonlyArray<[string, string, unknown]>) {
	const matches: StageMatch[] = [
		{ id: 'root', pathname: '/', handle: undefined },
		{ id: 'routes/forum-stage', pathname: '/', handle: undefined },
		...chain.map(([id, pathname, handle]) => ({ id, pathname, handle })),
	]
	return resolveStage(matches, new URL(href, 'http://localhost'))
}

function args(current: string, next: string): ShouldRevalidateFunctionArgs {
	return revalidateArgs({
		currentUrl: new URL(current, 'http://localhost'),
		nextUrl: new URL(next, 'http://localhost'),
	})
}

function revalidateArgs(
	overrides: Partial<ShouldRevalidateFunctionArgs> = {},
): ShouldRevalidateFunctionArgs {
	return {
		currentUrl: new URL('http://localhost/c/general/t/1'),
		nextUrl: new URL('http://localhost/c/general/t/2'),
		currentParams: { slug: 'general', id: '1' },
		nextParams: { slug: 'general', id: '2' },
		defaultShouldRevalidate: true,
		...overrides,
	}
}

describe('3-Depth Stage Manager routing & revalidation', () => {
	it('resolves depth, panes and links from the route handles', () => {
		const home = stageAt('/', [
			['routes/home', '/', defineStage({ layer: 'page', nav: true, wide: true })],
		])
		expect(home).toMatchObject({ depth: 0, nav: true, split: true, listHref: null })
		expect(
			stageAt('/notifications', [['routes/notifications', '/notifications', undefined]]).depth,
		).toBe(0)

		const category = stageAt('/c/general?page=2', [['routes/category', '/c/general', categoryList]])
		expect(category).toMatchObject({
			depth: 1,
			nav: true,
			split: true,
			listHref: '/c/general?cpage=2',
		})
		expect(stageDetailHref(category, '42')).toBe('/c/general/t/42?cpage=2')

		const thread = stageAt('/c/general/t/42?cpage=2&page=3', [
			['routes/category', '/c/general', categoryList],
			['routes/thread', '/c/general/t/42', detail],
		])
		expect(thread).toMatchObject({
			depth: 2,
			listHref: '/c/general?cpage=2',
			detailKey: '/c/general/t/42',
			backLabel: msg`返回列表`,
		})
		expect(
			stageAt('/c/general/new', [
				['routes/category', '/c/general', categoryList],
				['routes/thread-new', '/c/general/new', detail],
			]).depth,
		).toBe(2)

		const search = stageAt('/search/t/7?q=pg&threadsOnly=1&page=2&cpage=3', [
			['routes/search', '/search', searchList],
			['routes/search-thread', '/search/t/7', detail],
		])
		expect(search).toMatchObject({
			depth: 2,
			nav: false,
			listHref: '/search?q=pg&threadsOnly=1&cpage=3',
			backLabel: msg`返回结果`,
		})
		expect(stageDetailHref(search, '9', 'p1')).toBe(
			'/search/t/9?q=pg&threadsOnly=1&cpage=3#post-p1',
		)

		// A floor past the first goes through `?floor=`, which the thread page turns into its page.
		expect(stageDetailHref(search, '9', 14)).toBe(
			'/search/t/9?q=pg&threadsOnly=1&cpage=3&floor=14#post-14',
		)

		const profile = stageAt('/u/5', [['routes/user', '/u/5', userList]])
		expect(stageDetailHref(profile, '9')).toBe('/u/5/t/9')
	})

	it('listShouldRevalidate keeps a search list while threads beside it change', () => {
		const shouldRevalidate = listShouldRevalidate(['q', 'threadsOnly'])
		expect(shouldRevalidate(args('/search?q=pg', '/search/t/1?q=pg'))).toBe(false)
		expect(shouldRevalidate(args('/search/t/1?q=pg', '/search/t/2?q=pg&page=2'))).toBe(false)
		expect(shouldRevalidate(args('/search?q=pg&page=2', '/search/t/1?q=pg&cpage=2'))).toBe(false)
		expect(shouldRevalidate(args('/search/t/1?q=pg', '/search?q=mysql'))).toBe(true)
		expect(shouldRevalidate(args('/search/t/1?q=pg', '/search/t/1?q=pg&threadsOnly=1'))).toBe(true)
		expect(listPathOf('/u/5/t/9')).toBe('/u/5')
		expect(pagePathOf(new URL('https://f.test/c/general/t/1002.data?page=2'))).toBe(
			'/c/general/t/1002',
		)
		expect(pagePathOf(new URL('https://f.test/_root.data'))).toBe('/')
		expect(pagePathOf(new URL('https://f.test/c/general/t/1002'))).toBe('/c/general/t/1002')
		expect(listPathOf('/c/general/new/')).toBe('/c/general')
	})

	it('stageShouldRevalidate skips pure GET navigations and revalidates after mutations', () => {
		expect(stageShouldRevalidate(revalidateArgs())).toBe(false)
		expect(stageShouldRevalidate(revalidateArgs({ formMethod: 'GET' }))).toBe(false)
		expect(
			stageShouldRevalidate(
				revalidateArgs({ formAction: '/ext/reactions/toggle', formMethod: 'POST' }),
			),
		).toBe(false)
		expect(
			stageShouldRevalidate(revalidateArgs({ formAction: '/c/general/t/1', formMethod: 'POST' })),
		).toBe(true)
		expect(
			stageShouldRevalidate(revalidateArgs({ formAction: '/c/general/t/1', formMethod: 'DELETE' })),
		).toBe(true)
		// Explicit revalidator.revalidate() keeps identical URL with no formMethod
		expect(
			stageShouldRevalidate(
				revalidateArgs({
					currentUrl: new URL('http://localhost/c/general/t/1'),
					nextUrl: new URL('http://localhost/c/general/t/1'),
				}),
			),
		).toBe(true)
	})

	it('a category list keeps its thread list when switching threads or paginating thread posts', () => {
		const categoryStageShouldRevalidate = listShouldRevalidate()
		// Navigating /c/general/t/1 -> /c/general/t/2 keeps Pane 2 without refetching
		expect(categoryStageShouldRevalidate(revalidateArgs())).toBe(false)

		// Navigating /c/general -> /c/general/new keeps Pane 2 without refetching
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					currentUrl: new URL('http://localhost/c/general'),
					nextUrl: new URL('http://localhost/c/general/new'),
					currentParams: { slug: 'general' },
					nextParams: { slug: 'general' },
				}),
			),
		).toBe(false)

		// Paginating thread posts (?page=1 -> ?page=2) does NOT revalidate category thread list
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					currentUrl: new URL('http://localhost/c/general/t/1?page=1'),
					nextUrl: new URL('http://localhost/c/general/t/1?page=2'),
				}),
			),
		).toBe(false)

		// Clicking a thread from /c/general?cpage=2 -> /c/general/t/123?cpage=2 keeps Pane 2 page 2 without refetching
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					currentUrl: new URL('http://localhost/c/general?cpage=2'),
					nextUrl: new URL('http://localhost/c/general/t/123?cpage=2'),
					currentParams: { slug: 'general' },
					nextParams: { slug: 'general', id: '123' },
				}),
			),
		).toBe(false)

		// Legacy /c/general?page=2 -> /c/general/t/123?cpage=2 also keeps Pane 2 page 2 without refetching
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					currentUrl: new URL('http://localhost/c/general?page=2'),
					nextUrl: new URL('http://localhost/c/general/t/123?cpage=2'),
					currentParams: { slug: 'general' },
					nextParams: { slug: 'general', id: '123' },
				}),
			),
		).toBe(false)

		// Switching category slug revalidates
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					currentUrl: new URL('http://localhost/c/general'),
					nextUrl: new URL('http://localhost/c/plugins'),
					currentParams: { slug: 'general' },
					nextParams: { slug: 'plugins' },
				}),
			),
		).toBe(true)

		// Changing ?cpage= on a thread route revalidates Pane 2
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					currentUrl: new URL('http://localhost/c/general/t/1?cpage=1&page=3'),
					nextUrl: new URL('http://localhost/c/general/t/1?cpage=2&page=3'),
				}),
			),
		).toBe(true)

		// Changing ?page= on /c/general exact revalidates
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					currentUrl: new URL('http://localhost/c/general?page=1'),
					nextUrl: new URL('http://localhost/c/general?page=2'),
				}),
			),
		).toBe(true)

		// Extension action (/ext/*) does NOT revalidate category thread list
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					formMethod: 'POST',
					formAction: '/ext/reactions/toggle',
				}),
			),
		).toBe(false)

		// Explicit revalidator.revalidate() passes through defaultShouldRevalidate
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					currentUrl: new URL('http://localhost/c/general/t/1?cpage=2'),
					nextUrl: new URL('http://localhost/c/general/t/1?cpage=2'),
				}),
			),
		).toBe(true)

		// Submitting a forum mutation revalidates
		expect(
			categoryStageShouldRevalidate(
				revalidateArgs({
					formMethod: 'POST',
					formAction: '/c/general/t/1',
				}),
			),
		).toBe(true)
	})
})

describe('onlyTabChanged', () => {
	it("tells a switch between a list's own tabs from another list or page", () => {
		expect(onlyTabChanged('/u/ann', '/u/ann?tab=notes')).toBe(true)
		expect(onlyTabChanged('/u/ann?tab=notes&page=2', '/u/ann?page=2&tab=collections')).toBe(true)
		expect(onlyTabChanged('/u/ann?tab=notes', '/u/ann?tab=notes&page=2')).toBe(false)
		expect(onlyTabChanged('/u/ann?page=2', '/u/ann?tab=notes')).toBe(false)
		expect(onlyTabChanged('/u/ann', '/u/bob?tab=notes')).toBe(false)
	})
})

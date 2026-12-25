import type { ShouldRevalidateFunctionArgs } from 'react-router'
import { describe, expect, it } from 'vitest'

import { onlyPanelChanged, pageKeyOf, stageShouldRevalidate } from '../app/lib/revalidate'
import {
	defineStage,
	listPathOf,
	listShouldRevalidate,
	motionDepth,
	pageMotion,
	pagePathOf,
	resolveStage,
	stageMotion,
} from '../app/lib/stage'

describe('standalone page motion', () => {
	it('keeps the admin frame still across admin subroutes', () => {
		for (const [from, to] of [
			['/admin/site', '/admin/users'],
			['/admin/users', '/admin/roles'],
			['/admin/users', '/admin/users/42'],
			['/admin/site/categories/1', '/admin/site'],
			['/admin/check', '/admin/check'],
		]) {
			expect(pageMotion(from, to)).toBe('admin')
		}
	})

	it('preserves normal page motion outside the admin frame', () => {
		expect(pageMotion('/', '/admin/site')).toBe('page')
		expect(pageMotion('/admin/users', '/administrator')).toBe('page')
		expect(pageMotion('/search', '/search')).toBe('none')
	})
})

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

const move = (current: string, next: string, formMethod?: 'GET' | 'POST') =>
	onlyPanelChanged({ ...args(current, next), formMethod })

describe('panels of a page', () => {
	it('leaves the open plugin out of the page', () => {
		expect(pageKeyOf('/admin/plugins', '?plugin=core')).toBe('/admin/plugins')
		expect(pageKeyOf('/admin/plugins', '?q=a&plugin=core')).toBe('/admin/plugins')
		expect(pageKeyOf('/market/p/hello', '?q=hi&page=2')).toBe('/market/p/hello')
		expect(pageKeyOf('/search', '?plugin=core')).toBe('/search?plugin=core')
	})

	it('knows a navigation that only opens, switches or closes one', () => {
		expect(move('/admin/plugins', '/admin/plugins?plugin=core')).toBe(true)
		expect(move('/admin/plugins?plugin=core', '/admin/plugins?plugin=tags')).toBe(true)
		expect(move('/admin/plugins?plugin=core', '/admin/plugins')).toBe(true)
		// The list is filtered in the browser.
		expect(move('/admin/plugins', '/admin/plugins?q=a&status=failed')).toBe(true)
	})

	it('still loads for anything else', () => {
		expect(move('/admin/plugins?plugin=core', '/admin/plugins?page=2&plugin=core')).toBe(false)
		expect(move('/admin/plugins?plugin=core', '/admin/plugins?plugin=core')).toBe(false)
		expect(move('/admin/plugins', '/admin/plugins?plugin=core', 'POST')).toBe(false)
		expect(move('/admin/site', '/admin/plugins?plugin=core')).toBe(false)
	})
})

const admin = { layer: 'page', nav: true, wide: true, aside: true } as const
const at = (...specs: Parameters<typeof defineStage>[0][]) =>
	resolveStage(
		specs.map((spec, index) => ({
			id: String(index),
			pathname: '/admin/plugins',
			handle: defineStage(spec),
		})),
		new URL('http://localhost/admin/plugins'),
	)

describe('columns of a page', () => {
	it('keeps the frame’s column for a page inside it, which may add one of its own', () => {
		expect(at(admin)).toMatchObject({ aside: true, nested: false, pageDetail: false })
		expect(at(admin, { layer: 'page', nav: true })).toMatchObject({
			aside: true,
			nested: false,
			pageDetail: false,
		})
		expect(at(admin, { ...admin, nested: true })).toMatchObject({
			aside: true,
			nested: true,
			pageDetail: false,
		})
		expect(at(admin, { ...admin, nested: true, detail: true })).toMatchObject({
			aside: true,
			nested: true,
			pageDetail: true,
		})
		expect(at({ layer: 'page', nav: true })).toMatchObject({
			aside: false,
			nested: false,
			pageDetail: false,
		})
	})

	it('pushes and pops page details (e.g. market plugins) like list details', () => {
		const catalog = at({ layer: 'page', nav: true, aside: true })
		const plugin = at({ layer: 'page', nav: true, aside: true, detail: true })
		expect(motionDepth(catalog)).toBe(0)
		expect(motionDepth(plugin)).toBe(2)
		expect(stageMotion(catalog, plugin)).toBe('push')
		expect(stageMotion(plugin, catalog)).toBe('pop')
		expect(stageMotion(plugin, plugin)).toBe('none')
	})
})

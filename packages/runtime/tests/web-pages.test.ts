import { describe, expect, it } from 'vitest'

import { matchPluginPage, type RegisteredWebPluginPage } from '../src/web/pages.ts'

const detail = { path: ':id', component: null }
const pages: readonly RegisteredWebPluginPage[] = [
	{ pluginId: 'inbox', page: { path: '/inbox', component: null, detail } },
	{ pluginId: 'inbox', page: { path: '/inbox/pinned', component: null } },
	{ pluginId: 'feed', page: { path: '/feed', list: true, component: null, detail } },
	{
		pluginId: 'deep',
		page: { path: '/a/:b/:c', component: null, detail: { path: ':d/:e', component: null } },
	},
	{
		pluginId: 'deep',
		page: { path: '/a/:b', component: null, detail: { path: 't/:id', component: null } },
	},
	{
		pluginId: 'wide',
		page: { path: '/wide/:x', component: null, detail: { path: ':y', component: null } },
	},
]

describe('matchPluginPage details', () => {
	it('matches a page detail with the page path and the detail path parameters', () => {
		const match = matchPluginPage('/inbox/42', pages)
		expect(match?.pluginId).toBe('inbox')
		expect(match?.pagePath).toBe('/inbox')
		expect(match?.params).toEqual({})
		expect(match?.detail?.params).toEqual({ id: '42' })
		expect(match?.detail?.spec).toBe(detail)
		expect(match?.listPath).toBeNull()
		expect(match?.detailThreadId).toBeNull()
	})

	it('splits a parametrised page path from the detail', () => {
		const match = matchPluginPage('/wide/one/two', pages)
		expect(match?.pagePath).toBe('/wide/one')
		expect(match?.params).toEqual({ x: 'one' })
		expect(match?.detail?.params).toEqual({ x: 'one', y: 'two' })
	})

	it('serves the page itself, with no detail, on its own path', () => {
		expect(matchPluginPage('/inbox', pages)?.detail).toBeNull()
		expect(matchPluginPage('/inbox/', pages)?.pagePath).toBe('/inbox')
	})

	it('lets a path some page claims itself win over another page detail', () => {
		const match = matchPluginPage('/inbox/pinned', pages)
		expect(match?.page.path).toBe('/inbox/pinned')
		expect(match?.detail).toBeNull()
	})

	it('ignores a detail that cannot be routed', () => {
		// A list page opens threads at t/:id; its detail is not served.
		expect(matchPluginPage('/feed/42', pages)).toBeNull()
		expect(matchPluginPage('/feed/t/42', pages)?.detailThreadId).toBe('42')
		// The literal t is a thread's, and a path of more than four segments never reaches a route.
		expect(matchPluginPage('/a/x/t/9', pages)).toBeNull()
		expect(matchPluginPage('/a/x/y/z/w', pages)).toBeNull()
		expect(matchPluginPage('/inbox/1/2', pages)).toBeNull()
		expect(matchPluginPage('/nothing/1', pages)).toBeNull()
	})
})

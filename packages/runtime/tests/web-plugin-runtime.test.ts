import { describe, expect, it } from 'vitest'
import { PLUGIN_EPOCH_HEADER } from '../src/http'
import { getDevImportMap, PluginEpochTracker, serializeImportMap } from '../src/web'
import {
	collectWebPluginPages,
	findPluginPageConflicts,
	matchPluginPage,
	type PluginPageConflict,
	type RegisteredWebPluginPage,
} from '../src/web/pages.ts'

describe('@pluxum/runtime/web frontend plugin helpers (P0.7)', () => {
	it('detects X-Pluxum-Plugin-Epoch changes and serializes import maps safely', () => {
		const tracker = new PluginEpochTracker(1)
		expect(tracker.needsFullReload).toBe(false)

		expect(
			tracker.observeResponse(new Response(null, { headers: { [PLUGIN_EPOCH_HEADER]: '1' } })),
		).toBe(false)
		expect(
			tracker.observeResponse(new Response(null, { headers: { [PLUGIN_EPOCH_HEADER]: '2' } })),
		).toBe(true)
		expect(tracker.epoch).toBe(2)

		const devMap = getDevImportMap(['react', '@pluxum/ui'])
		expect(devMap.imports.react).toBe('/__pluxum_shared/react.js')
		expect(devMap.imports['@pluxum/ui']).toBe('/__pluxum_shared/pluxum__ui.js')
		expect(serializeImportMap({ imports: { a: '</script>' } })).not.toContain('</script>')
	})
})

describe('@pluxum/runtime/web plugin page matching (P3)', () => {
	it('strips every trailing slash from the URL and from page patterns', () => {
		const pages: readonly RegisteredWebPluginPage[] = [
			{ pluginId: 'tags', page: { path: '/tags//', component: null } },
		]
		expect(matchPluginPage('/tags///', pages)?.pagePath).toBe('/tags')
		expect(matchPluginPage('/tags', pages)?.pluginId).toBe('tags')
		expect(
			matchPluginPage('///', [{ pluginId: 'root', page: { path: '/', component: null } }])
				?.pagePath,
		).toBe('/')
	})

	it('never serves a page path of more than four segments', () => {
		const pages: readonly RegisteredWebPluginPage[] = [
			{ pluginId: 'deep', page: { path: '/a/b/c/d/e', component: null } },
			{ pluginId: 'deep', page: { path: '/a/b/c/d/e/f', list: true, component: null } },
			{ pluginId: 'ok', page: { path: '/w/x/y/z', component: null } },
		]
		expect(matchPluginPage('/a/b/c/d/e', pages)).toBeNull()
		expect(matchPluginPage('/a/b/c/d/e/f/t/1', pages)).toBeNull()
		expect(matchPluginPage('/w/x/y/z', pages)?.pluginId).toBe('ok')
	})

	it('prefers a static segment over a :param whatever the declaration order', () => {
		const pages: readonly RegisteredWebPluginPage[] = [
			{ pluginId: 'users', page: { path: '/u/:name', component: null } },
			{ pluginId: 'me', page: { path: '/u/me', component: null } },
			{ pluginId: 'any', page: { path: '/:section/settings', component: null } },
			{ pluginId: 'fixed', page: { path: '/forum/:tab', component: null } },
		]
		expect(matchPluginPage('/u/me', pages)?.pluginId).toBe('me')
		expect(matchPluginPage('/u/alice', pages)?.params).toEqual({ name: 'alice' })
		// The first segment decides: /forum/:tab beats /:section/settings.
		expect(matchPluginPage('/forum/settings', pages)?.pluginId).toBe('fixed')
		expect(matchPluginPage('/other/settings', pages)?.pluginId).toBe('any')
		// Equal specificity keeps declaration order.
		const tie: readonly RegisteredWebPluginPage[] = [
			{ pluginId: 'first', page: { path: '/x/:a', component: null } },
			{ pluginId: 'second', page: { path: '/x/:b', component: null } },
		]
		expect(matchPluginPage('/x/1', tie)?.pluginId).toBe('first')
	})

	it('prefers the more specific page detail too', () => {
		const pages: readonly RegisteredWebPluginPage[] = [
			{
				pluginId: 'generic',
				page: { path: '/docs', component: null, detail: { path: ':slug', component: null } },
			},
			{
				pluginId: 'generic',
				page: { path: '/:area', component: null, detail: { path: 'intro', component: null } },
			},
		]
		const match = matchPluginPage('/docs/intro', pages)
		expect(match?.pagePath).toBe('/docs')
		expect(match?.detail?.params).toEqual({ slug: 'intro' })
	})

	it('reports duplicate page paths and detail parameter overlaps', () => {
		const plugins = [
			{
				id: 'alpha',
				spec: {
					pages: [
						{ path: '/tags/:name', component: null },
						{ path: '/posts/:id', component: null, detail: { path: ':id', component: null } },
					],
				},
			},
			{ id: 'beta', spec: { pages: [{ path: '/tags/:slug/', component: null }] } },
		]
		const seen: PluginPageConflict[] = []
		const pages = collectWebPluginPages(plugins, { onConflict: (conflict) => seen.push(conflict) })
		expect(pages).toHaveLength(3)
		expect(seen).toEqual(findPluginPageConflicts(pages))
		expect(seen.map((conflict) => [conflict.kind, conflict.pattern, conflict.pluginIds])).toEqual([
			['detail-param-overlap', '/posts/:id', ['alpha']],
			['duplicate-path', '/tags/:', ['alpha', 'beta']],
		])
		expect(seen[0]?.message).toContain('"id"')
		expect(findPluginPageConflicts(collectWebPluginPages(plugins.slice(0, 1)))).toHaveLength(1)
	})
})

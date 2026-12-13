import { defineWebPlugin } from '@pluxum/sdk/web'
import { describe, expect, it } from 'vitest'
import { PLUGIN_EPOCH_HEADER } from '../src/http'
import {
	collectWebPluginPages,
	getDevImportMap,
	matchPluginPage,
	PluginEpochTracker,
	serializeImportMap,
} from '../src/web'

function DummyPage() {
	return null
}

describe('@pluxum/runtime/web frontend plugin helpers (P0.7)', () => {
	it('matches plugin pages and nested list t/:id details via React Router matchPath', () => {
		const plugin = defineWebPlugin({
			pages: [
				{ path: '/tags/:name', list: true, nav: true, component: DummyPage },
				{ path: '/about', list: false, component: DummyPage },
			],
		})
		const pages = collectWebPluginPages([{ id: 'tags', spec: plugin }])

		const listMatch = matchPluginPage('/tags/pluxum/', pages)
		expect(listMatch).not.toBeNull()
		expect(listMatch?.params.name).toBe('pluxum')
		expect(listMatch?.listPath).toBe('/tags/pluxum')
		expect(listMatch?.detailThreadId).toBeNull()

		const detailMatch = matchPluginPage('/tags/pluxum/t/42', pages)
		expect(detailMatch).not.toBeNull()
		expect(detailMatch?.params.name).toBe('pluxum')
		expect(detailMatch?.detailThreadId).toBe('42')
		expect(detailMatch?.listPath).toBe('/tags/pluxum')

		const staticMatch = matchPluginPage('/about/t/42', pages)
		expect(staticMatch).toBeNull()
	})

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

import { describe, expect, it } from 'vitest'
import { PLUGIN_EPOCH_HEADER } from '../src/http'
import { getDevImportMap, PluginEpochTracker, serializeImportMap } from '../src/web'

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

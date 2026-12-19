import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isWebPluginModule } from '@pluxum/sdk/web'
import {
	findWebPluginPackages,
	pluxumWebPluginsVite,
	WEB_PLUGINS_MODULE_ID,
	webPluginsModuleSource,
} from '../src/web/index.ts'

function fakeRoot(): string {
	const root = mkdtempSync(join(tmpdir(), 'pluxum-web-plugins-'))
	const write = (name: string, manifest: unknown) => {
		const dir = join(root, 'node_modules', name)
		mkdirSync(dir, { recursive: true })
		writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
	}
	write('@pluxum/posts', {
		name: '@pluxum/posts',
		exports: { '.': './x', './web': './w' },
		pluxum: { id: 'posts' },
	})
	write('@pluxum/tags', {
		name: '@pluxum/tags',
		exports: { '.': './x', './web': './w' },
		pluxum: { id: 'tags' },
	})
	write('@pluxum/search', {
		name: '@pluxum/search',
		exports: { '.': './x' },
		pluxum: { id: 'search' },
	})
	write('@pluxum/noid', { name: '@pluxum/noid', exports: { './web': './w' } })
	return root
}

describe('pluxumWebPluginsVite', () => {
	it('keeps only packages with a ./web export and a plugin id, sorted by id', () => {
		const root = fakeRoot()
		const found = findWebPluginPackages(
			['@pluxum/tags', '@pluxum/search', '@pluxum/posts', '@pluxum/noid', '@pluxum/missing'],
			root,
		)
		expect(found).toEqual([
			{ pluginId: 'posts', specifier: '@pluxum/posts/web' },
			{ pluginId: 'tags', specifier: '@pluxum/tags/web' },
		])
	})

	it('emits one lazy loader per package', () => {
		const source = webPluginsModuleSource([{ pluginId: 'tags', specifier: '@pluxum/tags/web' }])
		expect(source).toContain('"tags": () => import("@pluxum/tags/web")')
		expect(source.startsWith('export const webPluginLoaders = {')).toBe(true)
	})

	it('names the plugin and the virtual module id', () => {
		const plugin = pluxumWebPluginsVite({ packages: ['@pluxum/tags'], root: fakeRoot() })
		expect(plugin.name).toBe('pluxum:web-plugins')
		expect(WEB_PLUGINS_MODULE_ID).toBe('virtual:pluxum/web-plugins')
	})
})

describe('isWebPluginModule', () => {
	it('accepts an object with a webPlugins record only', () => {
		expect(isWebPluginModule({ webPlugins: {} })).toBe(true)
		expect(isWebPluginModule({ webPlugins: [] })).toBe(false)
		expect(isWebPluginModule({})).toBe(false)
		expect(isWebPluginModule(null)).toBe(false)
	})
})

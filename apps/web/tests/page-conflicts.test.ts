// Page addresses a plugin cannot have: the host's own routes and other extensions' pages.
import type { PluxumRuntime } from '@pluxum/runtime'
import { describe, expect, it } from 'vitest'

import {
	findPageConflicts,
	installedPageConflicts,
	reviewPageConflicts,
	type HostRoutes,
} from '../app/lib/page-conflicts.server'
import { registerWebPlugin } from '../app/lib/web-plugins'
import type { PluxumServerContext } from '../app/server-context'
import routes from '../app/routes'

type Entry = (typeof routes)[number]

/** The route config as the server build lists it: flat, by ID. */
function manifest(entries: readonly Entry[], parentId?: string): HostRoutes {
	return Object.assign(
		{},
		...entries.map((entry) => {
			const id = entry.id ?? entry.file.replace(/\.tsx?$/, '')
			const { path, index } = entry
			return { [id]: { id, parentId, path, index }, ...manifest(entry.children ?? [], id) }
		}),
	)
}

const HOST = manifest(routes)
const page = (path: string) => ({ path, component: () => null })

function server(webPlugins: Record<string, object>): PluxumServerContext {
	const runtime = {
		listWebFrontends: () => [{ id: 'greeter', bundle: {}, module: { webPlugins } }],
	}
	return {
		apiFetch: async () => new Response(),
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the frontends are read
		runtime: runtime as unknown as PluxumRuntime,
		epoch: 1,
		importMap: null,
		hostRoutes: async () => HOST,
	}
}

describe('plugin page conflicts', () => {
	it('names the paths the host serves itself', () => {
		const taken = [
			'/',
			'/search',
			'/admin/plugins',
			'/c/:slug',
			'/u/:name',
			'/t/:id',
			'/feed.xml',
			'/api/hello',
			'/assets',
		]
		const free = ['/hello', '/hello/:name', '/search/advanced', '/:anything', '/hello/t/:id']
		expect(findPageConflicts([...taken, ...free], HOST, [])).toEqual(
			taken.map((path) => ({ path, extId: null })),
		)
	})

	it('names the extension that has the same path, whatever its parameters are called', () => {
		const others = [{ pluginId: 'forum-tags', page: page('/tags/:tag') }]
		expect(findPageConflicts(['/tags/:name', '/tags', '/tags/new'], HOST, others)).toEqual([
			{ path: '/tags/:name', extId: 'forum-tags' },
		])
	})

	it('compares with every other extension, but not with the plugin itself', async () => {
		registerWebPlugin('fixture-pages', { pages: [page('/fixture-taken')] })
		const context = server({ greeter: { pages: [page('/greeter'), page('/fixture-taken')] } })
		expect(await installedPageConflicts(context)).toEqual({
			greeter: [{ path: '/fixture-taken', extId: 'fixture-pages' }],
		})
		expect(await reviewPageConflicts(context, 'greeter', ['/greeter', '/login'])).toEqual([
			{ path: '/login', extId: null },
		])
		expect(
			await installedPageConflicts(server({ greeter: { pages: [page('/greeter')] } })),
		).toEqual({})
	})
})

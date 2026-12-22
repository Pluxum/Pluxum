// Where a plugin's pages collide with the host's own routes or with other extensions' pages. The
// router quietly prefers the host and the first declared extension, so a colliding page just never
// opens; the admin pages say so before and after the install.
import { findPluginPageConflicts, type RegisteredWebPluginPage } from '@pluxum/runtime/web/pages'
import { isWebPluginModule } from '@pluxum/sdk/web'
import { matchRoutes, type RouteObject } from 'react-router'

import type { PluxumServerContext } from '../server-context'
import type { PageConflict } from './plugin-install'
import { webPluginSpecs } from './web-plugins'

interface HostRoute {
	readonly id: string
	readonly parentId?: string
	readonly path?: string
	readonly index?: boolean
}

/** The host's routes as in the server build, by route ID. */
export type HostRoutes = Readonly<Record<string, HostRoute | undefined>>

/** First path segments the server answers before any page is looked up. */
const RESERVED_SEGMENTS: ReadonlySet<string> = new Set([
	'.well-known',
	'ap',
	'api',
	'assets',
	'nodeinfo',
	'plugin-assets',
])

/** Stands for any value of a `:param`; no host route is named like it. */
const ANY_VALUE = '~'

function routeTree(routes: HostRoutes, parentId?: string): RouteObject[] {
	return Object.values(routes).flatMap((route): RouteObject[] => {
		if (route === undefined || route.parentId !== parentId) return []
		const { id, path } = route
		if (route.index === true) return [{ id, path, index: true }]
		return [{ id, path, children: routeTree(routes, id) }]
	})
}

function hostTakes(tree: RouteObject[], path: string): boolean {
	const segments = path.split('/').filter((segment) => segment !== '')
	if (RESERVED_SEGMENTS.has(segments[0] ?? '')) return true
	const example = segments
		.map((segment) => (segment.startsWith(':') || segment === '*' ? ANY_VALUE : segment))
		.join('/')
	const id = matchRoutes(tree, `/${example}`)?.at(-1)?.route.id ?? ''
	return id !== '' && id !== 'routes/not-found' && !id.startsWith('routes/plugin-page-')
}

/** The conflicts of `paths` with the host's `routes` and with the pages of `others`. */
export function findPageConflicts(
	paths: readonly string[],
	routes: HostRoutes,
	others: readonly RegisteredWebPluginPage[],
): PageConflict[] {
	const tree = routeTree(routes)
	return [...new Set(paths)].flatMap((path): PageConflict[] => {
		if (hostTakes(tree, path)) return [{ path, extId: null }]
		const rival = others.find(({ page }) =>
			findPluginPageConflicts([
				{ pluginId: 'other', page: { ...page, detail: undefined } },
				{ pluginId: 'own', page: { ...page, path, detail: undefined } },
			]).some(({ kind }) => kind === 'duplicate-path'),
		)
		return rival === undefined ? [] : [{ path, extId: rival.pluginId }]
	})
}

function otherPages(own: ReadonlySet<string>): RegisteredWebPluginPage[] {
	return [...webPluginSpecs()].flatMap(([pluginId, spec]) =>
		own.has(pluginId) ? [] : (spec.pages ?? []).map((page) => ({ pluginId, page })),
	)
}

/** The conflicts a plugin under review would have, going by the page paths its author declared. */
export async function reviewPageConflicts(
	{ runtime, hostRoutes }: PluxumServerContext,
	pluginId: string,
	paths: readonly string[],
): Promise<PageConflict[]> {
	if (paths.length === 0) return []
	// An upgrade replaces the pages of the version that runs now.
	const module = runtime.listWebFrontends().find(({ id }) => id === pluginId)?.module
	const own = new Set(isWebPluginModule(module) ? Object.keys(module.webPlugins) : [])
	return findPageConflicts(paths, await hostRoutes(), otherPages(own))
}

/** The conflicts of every installed plugin that has some, by plugin ID, from its loaded pages. */
export async function installedPageConflicts({
	runtime,
	hostRoutes,
}: PluxumServerContext): Promise<Readonly<Record<string, PageConflict[]>>> {
	const frontends = runtime.listWebFrontends()
	if (frontends.length === 0) return {}
	const routes = await hostRoutes()
	return Object.fromEntries(
		frontends.flatMap(({ id, module }) => {
			if (!isWebPluginModule(module)) return []
			const paths = Object.values(module.webPlugins).flatMap(({ pages }) =>
				(pages ?? []).map(({ path }) => path),
			)
			const own = new Set(Object.keys(module.webPlugins))
			const conflicts = findPageConflicts(paths, routes, otherPages(own))
			return conflicts.length === 0 ? [] : [[id, conflicts] as const]
		}),
	)
}

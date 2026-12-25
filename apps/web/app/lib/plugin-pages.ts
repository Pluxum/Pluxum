// Plugin pages (`WebPluginSpec.pages`) as the host serves them. Pure and browser-safe: the route
// dispatches with it on the server, and the browser revalidates a page's list with it.
import { msg } from '@lingui/core/macro'
import {
	collectWebPluginPages,
	matchPluginPage,
	type MatchedPluginPage,
	type PluginPageConflict,
} from '@pluxum/runtime/web/pages'
import type { WebPluginSpec } from '@pluxum/sdk/web'

import { listPathOf, type StageSpec } from './stage'
import { webPluginSpecs } from './web-plugins'

/**
 * Most segments a plugin page's `path` may have. React Router cannot nest a detail route under a
 * splat, so routes.ts mounts one list route (and its `t/:id` detail) per page depth; a page is
 * served by the route of its own depth.
 */
export const PLUGIN_PAGE_DEPTH = 4

export type ResolvedPluginPage = MatchedPluginPage

const warnedConflicts = new Set<string>()

function warnPluginPageConflict(conflict: PluginPageConflict): void {
	const key = `${conflict.kind}:${conflict.pattern}:${conflict.pluginIds.join(',')}`
	if (warnedConflicts.has(key)) return
	warnedConflicts.add(key)
	console.warn(`[pluxum] ${conflict.message}`)
}

/**
 * The plugin page that serves `pathname`. Only extensions in `enabled` (the ones `/meta` lists)
 * dispatch; `null` accepts every loaded one, for places that only read the page's spec.
 */
export function resolvePluginPage(
	pathname: string,
	enabled: ReadonlySet<string> | null,
	specs: ReadonlyMap<string, WebPluginSpec> = webPluginSpecs(),
): ResolvedPluginPage | null {
	const plugins = [...specs]
		.filter(([extId]) => enabled === null || enabled.has(extId))
		.map(([id, spec]) => ({ id, spec }))
	return matchPluginPage(
		pathname,
		collectWebPluginPages(plugins, { onConflict: warnPluginPageConflict }),
	)
}

/** The stage handle semantics of a page, from the spec's fields. */
export function pluginStageSpec(page: ResolvedPluginPage['page'], hasDetail = false): StageSpec {
	if (page.list !== true) {
		return {
			layer: 'page',
			nav: page.nav === true,
			wide: page.wide === true,
			aside: page.aside === true,
			...(page.aside === true && hasDetail ? { detail: true } : {}),
		}
	}
	return {
		layer: 'list',
		nav: page.nav === true,
		carry: page.carry ?? [],
		// A string is looked up as its own message id (shown as is when the catalog lacks it); a `msg`
		// descriptor is translated when the bar renders. The default is the core's.
		backLabel:
			page.backLabel === undefined
				? msg`返回列表`
				: typeof page.backLabel === 'string'
					? { id: page.backLabel, message: page.backLabel }
					: page.backLabel,
	}
}

/** The list path a plugin page's route serves: the URL without the detail's `/t/:id`. */
export function pluginPagePath(pathname: string, detailOpen: boolean): string {
	return detailOpen ? listPathOf(pathname) : pathname
}

// The server half of plugin pages: the host's in-process forum API as a page loader receives it
// (`WebPluginApi`), and the dispatch routes/plugin-page.tsx runs on every visit.
import type { WebPluginApi, WebPluginText } from '@pluxum/sdk/web'
import { isDetailPath } from '@pluxum/ui'
import { data } from 'react-router'

import { call, forumApi, orThrow, type CallInit } from './forum-api.server'
import { i18nFromRequest } from './i18n.server'
import { pluginPagePath, pluginStageSpec, resolvePluginPage } from './plugin-pages'
import { listPageOf, pagePathOf } from './stage'
import { loadWebPlugins } from './web-plugins'
import { runningExtensionSet } from './extensions'

/** A page's loader that takes longer than this fails the page instead of holding the request. */
export const PAGE_LOADER_TIMEOUT_MS = 10_000

export function pluginApiFor(request: Request): WebPluginApi {
	return {
		call: <T>(path: string, init?: CallInit) => call<T>(request, path, init),
		orThrow,
	}
}

function decodeParam(value: string | undefined): string | undefined {
	if (value === undefined) return undefined
	try {
		return decodeURIComponent(value)
	} catch {
		return value
	}
}

/** `matchPath` hands back segments as the URL spells them; pages receive them decoded. */
function decodeParams(
	params: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string | undefined>> {
	return Object.fromEntries(Object.entries(params).map(([key, value]) => [key, decodeParam(value)]))
}

function notFound(): never {
	// oxlint-disable-next-line only-throw-error -- React Router's contract for an error response.
	throw new Response(null, { status: 404 })
}

async function withTimeout<T>(work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(data('Page timed out', { status: 504 })),
			PAGE_LOADER_TIMEOUT_MS,
		)
	})
	try {
		return await Promise.race([work, timeout])
	} finally {
		clearTimeout(timer)
	}
}

/** A page title as text: a `msg` descriptor is translated with the request's language. */
async function translatedTitle(
	request: Request,
	title: WebPluginText | undefined,
): Promise<string | undefined> {
	if (title === undefined || typeof title === 'string') return title
	return (await i18nFromRequest(request))._(title)
}

/**
 * Picks the plugin page for a visit and runs its loader. 404 for a URL no page claims, for a
 * page whose extension `/meta` does not list (stopped), and for a thread beside a page that is not
 * a list. `detailOpen`: the visit is a thread (`t/:id`) beside the page.
 */
export async function loadPluginPage(request: Request, url: URL, detailOpen: boolean) {
	const [meta] = await Promise.all([forumApi.meta(request), loadWebPlugins()])
	const enabled = runningExtensionSet(orThrow(meta))

	const listPath = pluginPagePath(pagePathOf(url), detailOpen)
	const matched = resolvePluginPage(listPath, enabled)
	if (matched === null || (detailOpen && matched.page.list !== true)) notFound()

	const { page } = matched
	const params = decodeParams(matched.params)
	const result = await withTimeout(
		Promise.resolve(
			page.loader?.({
				request,
				url,
				params,
				page: listPageOf(url, isDetailPath(url.pathname)),
				api: pluginApiFor(request),
			}),
		),
	)
	return {
		extId: matched.pluginId,
		path: page.path,
		listPath,
		params,
		data: result?.data,
		title: await translatedTitle(request, result?.title),
		description: result?.description,
		stage: pluginStageSpec(page),
	}
}

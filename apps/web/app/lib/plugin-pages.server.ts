// The server half of plugin pages: the host's in-process forum API as a page loader receives it
// (`WebPluginApi`), and the dispatch routes/plugin-page.tsx runs on every visit.
import type { I18n } from '@lingui/core'
import type { WebPluginApi, WebPluginText } from '@pluxum/sdk/web'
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

function requestWithSignal(request: Request, signal: AbortSignal): Request {
	if (request.signal === signal) return request
	return new Request(request.url, {
		method: request.method,
		headers: request.headers,
		signal,
	})
}

async function withTimeout<T>(
	parentSignal: AbortSignal,
	work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const controller = new AbortController()
	const onParentAbort = () => controller.abort(parentSignal.reason)
	if (parentSignal.aborted) {
		controller.abort(parentSignal.reason)
	} else {
		parentSignal.addEventListener('abort', onParentAbort, { once: true })
	}
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			const timeoutError = data('Page timed out', { status: 504 })
			controller.abort(timeoutError)
			reject(timeoutError)
		}, PAGE_LOADER_TIMEOUT_MS)
	})
	const workPromise = (async () => work(controller.signal))()
	// Prevent unhandled rejections if the loader settles with an abort error after the timeout wins.
	workPromise.catch(() => undefined)
	try {
		return await Promise.race([workPromise, timeout])
	} finally {
		clearTimeout(timer)
		parentSignal.removeEventListener('abort', onParentAbort)
	}
}

/** A page title as text: a `msg` descriptor is translated with the request's language. */
function translatedTitle(i18n: I18n, title: WebPluginText | undefined): string | undefined {
	if (title === undefined || typeof title === 'string') return title
	return i18n._(title)
}

/**
 * Picks the plugin page for a visit and runs its loader. 404 for a URL no page claims, for a
 * page whose extension `/meta` does not list (stopped), and for a thread beside a page that is not
 * a list. `detailOpen`: the visit is a thread (`t/:id`) beside the page. A visit to the page's own
 * `detail` runs the page's loader and the detail's together, each against its own timeout.
 */
export async function loadPluginPage(request: Request, url: URL, detailOpen: boolean) {
	const [metaResult] = await Promise.all([forumApi.meta(request), loadWebPlugins()])
	const meta = orThrow(metaResult)
	const enabled = runningExtensionSet(meta)

	const visitPath = pluginPagePath(pagePathOf(url), detailOpen)
	const matched = resolvePluginPage(visitPath, enabled)
	if (matched === null || (detailOpen && matched.page.list !== true)) notFound()

	const { page } = matched
	const pageParams = decodeParams(matched.params)
	const detailParams = matched.detail === null ? null : decodeParams(matched.detail.params)
	const i18n = await i18nFromRequest(request)
	const args = {
		url,
		page: listPageOf(url, detailOpen),
		meta,
		i18n,
	}
	const pageLoader = page.loader
	const detailLoader = matched.detail?.spec.loader
	const [result, detailResult] = await Promise.all([
		withTimeout(request.signal, async (signal) => {
			if (pageLoader === undefined) return undefined
			const scopedRequest = requestWithSignal(request, signal)
			return pageLoader({
				...args,
				request: scopedRequest,
				api: pluginApiFor(scopedRequest),
				params: pageParams,
			})
		}),
		matched.detail === null || detailParams === null
			? undefined
			: withTimeout(request.signal, async (signal) => {
					if (detailLoader === undefined) return undefined
					const scopedRequest = requestWithSignal(request, signal)
					return detailLoader({
						...args,
						request: scopedRequest,
						api: pluginApiFor(scopedRequest),
						params: detailParams,
					})
				}),
	])
	return {
		extId: matched.pluginId,
		path: page.path,
		// The list a thread opens beside, or the page itself under its own detail.
		listPath: matched.detail === null ? visitPath : matched.pagePath,
		params: detailParams ?? pageParams,
		data: result?.data,
		detail:
			matched.detail === null ? null : { path: matched.detail.spec.path, data: detailResult?.data },
		title: translatedTitle(i18n, detailResult?.title ?? result?.title),
		description: detailResult?.description ?? result?.description,
		stage: pluginStageSpec(page, matched.detail !== null),
	}
}

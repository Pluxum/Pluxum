// A page a plugin contributes (`WebPluginSpec.pages`). routes.ts mounts this module once per path
// depth inside the stage layout, after every core route, each with the thread detail
// (`t/:id`) beside it; the loader below picks the page by URL. A page is served only while its
// extension is listed by `/meta` (running); otherwise, and for any URL no page claims, it is a 404
// like the catch-all route's.
import type { WebPluginPageDetailProps, WebPluginPageProps } from '@pluxum/sdk/web'
import { PluginErrorBoundary } from '@pluxum/sdk/web'
import { useLingui } from '@lingui/react/macro'
import { Suspense, type ComponentType, type ReactNode } from 'react'
import type { ShouldRevalidateFunctionArgs } from 'react-router'

import type { Route } from './+types/plugin-page'
import { StageSplit, useStage } from '../components/stage/stage'
import { resolvePluginPage } from '../lib/plugin-pages'
import { loadPluginPage } from '../lib/plugin-pages.server'
import { pageTitle } from '../lib/site'
import { LIST_PAGE_PARAM, listPageOf, pagePathOf, stageFromLoader } from '../lib/stage'
import { webPluginSpec } from '../lib/web-plugins'

export const handle = stageFromLoader

export function loader({ request, params, url }: Route.LoaderArgs) {
	return loadPluginPage(request, new URL(url), params.id !== undefined)
}

export function meta({ loaderData, matches }: Route.MetaArgs): Route.MetaDescriptors {
	const root = matches[0].loaderData
	const description = loaderData?.description
	return [
		{ title: pageTitle(root, loaderData?.title) },
		...(description === undefined || description === ''
			? []
			: [{ name: 'description', content: description }]),
	]
}

/**
 * A list page keeps its list while details beside it change, like every core list; the page
 * names the query parameters that define it (`carry`). A page that is not a list reloads on any
 * change.
 */
function pluginListQuery(url: URL, carry: readonly string[], detailOpen: boolean): string {
	const params = new URLSearchParams()
	for (const name of carry) {
		const value = url.searchParams.get(name)
		if (value !== null && value !== '') params.set(name, value)
	}
	const page = listPageOf(url, detailOpen)
	if (page > 1) params.set(LIST_PAGE_PARAM, String(page))
	return params.toString()
}

export function shouldRevalidate(args: ShouldRevalidateFunctionArgs): boolean {
	const { currentUrl, nextUrl, currentParams, nextParams, formMethod, formAction } = args
	const nextPath = pagePathOf(nextUrl)
	const next = resolvePluginPage(nextPath, null)
	if (next?.page.list !== true) return args.defaultShouldRevalidate
	if (formAction?.startsWith('/ext/') === true) return false
	const sameUrl =
		currentUrl.pathname === nextUrl.pathname &&
		currentUrl.search === nextUrl.search &&
		currentUrl.hash === nextUrl.hash
	if (!formMethod && sameUrl) return args.defaultShouldRevalidate
	if (formMethod && formMethod !== 'GET') return args.defaultShouldRevalidate
	const currentPath = pagePathOf(currentUrl)
	const current = resolvePluginPage(currentPath, null)
	if (current === null || current.listPath !== next.listPath) return args.defaultShouldRevalidate
	const carry = next.page.carry ?? []
	const currentDetailOpen = currentParams.id !== undefined || current.detailThreadId !== null
	const nextDetailOpen = nextParams.id !== undefined || next.detailThreadId !== null
	return pluginListQuery(currentUrl, carry, currentDetailOpen) ===
		pluginListQuery(nextUrl, carry, nextDetailOpen)
		? false
		: args.defaultShouldRevalidate
}

export default function PluginPage({ loaderData }: Pick<Route.ComponentProps, 'loaderData'>) {
	const { extId, path, listPath, params, data: pageData, detail, title } = loaderData
	const { t } = useLingui()
	const stage = useStage()
	const spec = webPluginSpec(extId)?.pages?.find((page) => page.path === path)
	if (spec === undefined || typeof spec.component !== 'function') {
		return (
			<div
				role="status"
				data-plugin-missing={extId}
				className="text-ink-weak flex flex-col items-center justify-center gap-2 px-6 py-16 text-center text-ui"
			>
				<p>{t`此模块页面暂时不可用，请刷新页面后重试。`}</p>
			</div>
		)
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked function component
	const Page = spec.component as ComponentType<WebPluginPageProps>
	const detailComponent = spec.detail?.component
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked function component
	const Detail = (
		typeof detailComponent === 'function' ? detailComponent : null
	) as ComponentType<WebPluginPageDetailProps> | null
	const renderDetail =
		detail === null || Detail === null
			? null
			: (context?: unknown): ReactNode => (
					// The detail has its own boundary and restarts for another one, so one that fails never
					// takes the page (or the next detail) down with it.
					<PluginErrorBoundary
						key={`${extId}:${detail.path}:${JSON.stringify(params)}`}
						pluginId={extId}
					>
						<Suspense fallback={null}>
							<Detail params={params} data={detail.data} context={context} />
						</Suspense>
					</PluginErrorBoundary>
				)
	const detailOpen = stage.depth === 2 || renderDetail !== null

	const body = (
		// Another page, or an error in one, never leaks into the next.
		<PluginErrorBoundary key={`${extId}:${listPath}`} pluginId={extId}>
			<Suspense fallback={null}>
				<Page
					params={params}
					listPath={spec.list === true ? listPath : null}
					detailOpen={detailOpen}
					data={pageData}
					renderDetail={renderDetail}
				/>
			</Suspense>
		</PluginErrorBoundary>
	)
	if (spec.list !== true) return body
	return (
		<StageSplit label={title ?? path} short={title}>
			{() => body}
		</StageSplit>
	)
}

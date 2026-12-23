// Shared by the tests of pages that moved into plugins: the real route table, the loader the host
// runs for a visit, and a router that draws the page the way the app does.
import { I18nProvider } from '@lingui/react'
import type { RouteConfigEntry } from '@react-router/dev/routes'
import { WebHostProvider } from '@pluxum/sdk/web'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import {
	createMemoryRouter,
	matchRoutes,
	RouterProvider,
	useLoaderData,
	type RouteObject,
} from 'react-router'

import { createI18n } from '../../app/lib/i18n'
import { loadPluginPage } from '../../app/lib/plugin-pages.server'
import { defineStage } from '../../app/lib/stage'
import { webHostBridge } from '../../app/lib/web-host'
import coreRoutes from '../../app/routes'
import PluginPage, { handle as pluginPageHandle } from '../../app/routes/plugin-page'

export const ORIGIN = 'http://localhost'

function entryToRoute(entry: RouteConfigEntry): RouteObject {
	const base = { id: entry.id ?? entry.file.replace(/\.tsx?$/, ''), path: entry.path }
	const children = entry.children?.map(entryToRoute)
	return entry.index === true
		? { ...base, index: true }
		: children === undefined || children.length === 0
			? base
			: { ...base, children }
}

/** The route ids the real `routes.ts` matches `pathname` with, outermost first. */
export function matchedIds(pathname: string): string[] {
	const entries = Array.isArray(coreRoutes) ? coreRoutes : []
	const matches = matchRoutes(entries.map(entryToRoute), pathname) ?? []
	return matches.map((match) => match.route.id ?? '')
}

/** What the host's loader returns for a visit (`detailId`: a thread is open beside the page). */
export function runPage(pathname: string, detailId?: string) {
	return loadPluginPage(
		new Request(new URL(pathname, ORIGIN)),
		new URL(pathname, ORIGIN),
		detailId !== undefined,
	)
}

/** The status of what a loader threw: a `Response`, or the `data()` that `orThrow` throws. */
export function statusOf(error: unknown): number | undefined {
	if (error instanceof Response) return error.status
	const init: unknown =
		typeof error === 'object' && error !== null ? Reflect.get(error, 'init') : null
	const status: unknown =
		typeof init === 'object' && init !== null ? Reflect.get(init, 'status') : null
	return typeof status === 'number' ? status : undefined
}

export async function failureOf(work: Promise<unknown>): Promise<unknown> {
	try {
		await work
	} catch (error) {
		return error
	}
	throw new Error('expected the loader to throw')
}

export function pageArgs(from: string, to: string) {
	return {
		currentUrl: new URL(from, ORIGIN),
		nextUrl: new URL(to, ORIGIN),
		currentParams: {},
		nextParams: {},
		defaultShouldRevalidate: true,
	}
}

function Page() {
	return (
		<PluginPage loaderData={useLoaderData<ComponentProps<typeof PluginPage>['loaderData']>()} />
	)
}

const routeLoader = ({ request, params }: { request: Request; params: { id?: string } }) =>
	loadPluginPage(request, new URL(request.url), params.id !== undefined)

/** Draws `pathname` with the plugin page route of each depth, inside a root that carries `meta`. */
export async function renderPage(container: HTMLElement, pathname: string, meta: unknown) {
	const router = createMemoryRouter(
		[
			{
				id: 'root',
				path: '/',
				loader: () => ({ meta }),
				children: [
					{
						path: ':p1',
						id: 'routes/plugin-page-1',
						handle: pluginPageHandle,
						loader: routeLoader,
						Component: Page,
						children: [
							{
								path: 't/:id',
								id: 'routes/plugin-page-1-thread',
								handle: defineStage({ layer: 'detail' }),
								Component: () => <p data-fixture="detail">thread</p>,
							},
						],
					},
					{
						path: ':p1/:p2',
						id: 'routes/plugin-page-2',
						handle: pluginPageHandle,
						loader: routeLoader,
						Component: Page,
					},
					{
						path: ':p1/:p2/:p3',
						id: 'routes/plugin-page-3',
						handle: pluginPageHandle,
						loader: routeLoader,
						Component: Page,
					},
				],
			},
		],
		{ initialEntries: [pathname] },
	)
	const root = createRoot(container)
	await act(async () => {
		root.render(
			<I18nProvider i18n={createI18n()}>
				<WebHostProvider bridge={webHostBridge}>
					<RouterProvider router={router} />
				</WebHostProvider>
			</I18nProvider>,
		)
	})
	return { router, root }
}

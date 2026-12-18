// A test-only extension with pages: nothing in the real plugins is touched. It stands for what a
// package's `./web` entry exports (`webPlugins`).
import {
	defineWebPlugin,
	defineWebPluginPage,
	type WebPluginApiResult,
	type WebPluginPageDetailProps,
	type WebPluginPageProps,
} from '@pluxum/sdk/web'
import type { ReactNode } from 'react'

export const FIXTURE_EXT_ID = 'fixture-pages'

export type FixtureListData = Readonly<{
	rows: readonly string[]
	order: string
	page: number
	name: string | undefined
}>

function FixtureList({ data, detailOpen, listPath, params }: WebPluginPageProps<FixtureListData>) {
	return (
		<div data-fixture="list" data-detail-open={String(detailOpen)} data-list-path={listPath}>
			<h2>rows:{data.rows.join(',')}</h2>
			<p data-order={data.order} data-page={data.page} data-name={params.name ?? data.name ?? ''} />
		</div>
	)
}

function FixtureAbout({ data }: WebPluginPageProps): ReactNode {
	return <p data-fixture="about">{data === undefined ? 'no data' : 'has data'}</p>
}

export type FixtureInboxData = Readonly<{ rows: readonly string[]; viewer: string | null }>
export type FixtureInboxDetail = Readonly<{ body: string }>

/** A page that keeps a pane of its own and hands the open detail a context, like an inbox. */
function FixtureInbox({
	data,
	params,
	detailOpen,
	renderDetail,
}: WebPluginPageProps<FixtureInboxData, { refresh: string }>) {
	return (
		<div data-fixture="inbox" data-detail-open={String(detailOpen)} data-open-id={params.id ?? ''}>
			<ul data-inbox-pane>
				{data.rows.map((row) => (
					<li key={row}>{row}</li>
				))}
			</ul>
			<p data-viewer={data.viewer ?? ''} />
			{renderDetail === null ? null : renderDetail({ refresh: 'ctx' })}
		</div>
	)
}

function FixtureInboxDetailView({
	data,
	params,
	context,
}: WebPluginPageDetailProps<FixtureInboxDetail, { refresh: string }>) {
	if (params.id === 'boom') throw new Error('fixture detail failed')
	return (
		<section data-fixture="inbox-detail" data-id={params.id} data-context={context?.refresh}>
			{data.body}
		</section>
	)
}

function FixtureBroken(): ReactNode {
	throw new Error('fixture page failed')
}

function FixtureSearch(): ReactNode {
	return <p data-fixture="shadow-search">plugin search</p>
}

export const fixtureWebPlugin = defineWebPlugin({
	pages: [
		defineWebPluginPage<FixtureListData>({
			path: '/fixture-list',
			list: true,
			nav: true,
			carry: ['order'],
			backLabel: 'Back to fixture',
			async loader({ url, page, api }) {
				const order = url.searchParams.get('order') ?? 'active'
				const result: WebPluginApiResult<{ rows: string[] }> = await api.call(
					`/fixture/rows?order=${order}`,
				)
				const { rows } = api.orThrow(result)
				return { data: { rows, order, page, name: undefined }, title: 'Fixture list' }
			},
			component: FixtureList,
		}),
		defineWebPluginPage<FixtureListData>({
			path: '/fixture-group/:name',
			list: true,
			async loader({ params, page, api }) {
				const { rows } = api.orThrow(await api.call<{ rows: string[] }>('/fixture/rows'))
				return { data: { rows, order: 'active', page, name: params.name }, title: params.name }
			},
			component: FixtureList,
		}),
		{ path: '/fixture-about', nav: true, wide: true, component: FixtureAbout },
		defineWebPluginPage<FixtureInboxData, FixtureInboxDetail, { refresh: string }>({
			path: '/fixture-inbox',
			nav: true,
			wide: true,
			async loader({ api, meta }) {
				const { rows } = api.orThrow(await api.call<{ rows: string[] }>('/fixture/rows'))
				return { data: { rows, viewer: meta.viewer.user?.handle ?? null }, title: 'Fixture inbox' }
			},
			component: FixtureInbox,
			detail: {
				path: ':id',
				async loader({ params, api }) {
					const { body } = api.orThrow(
						await api.call<{ body: string }>(`/fixture/message?id=${params.id ?? ''}`),
					)
					return { data: { body }, title: `Message ${params.id}` }
				},
				component: FixtureInboxDetailView,
			},
		}),
		// A page's own path wins over a detail of another page.
		{ path: '/fixture-inbox/pinned', component: FixtureAbout },
		// A list page's detail is its threads; a `detail` beside `list` is ignored.
		{
			path: '/fixture-feed',
			list: true,
			component: FixtureList,
			detail: { path: ':id', component: FixtureAbout },
		},
		{ path: '/fixture-broken', component: FixtureBroken },
		// A path a core route owns: the core page must keep serving it.
		{ path: '/search', component: FixtureSearch },
	],
})

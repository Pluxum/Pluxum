// A test-only extension with pages: nothing in the real plugins is touched. It stands for what a
// package's `./web` entry exports (`webPlugins`).
import {
	defineWebPlugin,
	defineWebPluginPage,
	type WebPluginApiResult,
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
		{ path: '/fixture-broken', component: FixtureBroken },
		// A path a core route owns: the core page must keep serving it.
		{ path: '/search', component: FixtureSearch },
	],
})

import { defineWebPlugin, usePluginConfig, type WebPluginPageProps } from '@pluxum/sdk/web'
import { Button, usePluxumUiTheme } from '@pluxum/ui'
import React, { useState, type ReactNode } from 'react'
import { Link } from 'react-router'

if (typeof window !== 'undefined') {
	Reflect.set(globalThis, 'pluxumExtReact', React)
}

export const reactRef: typeof React = React

function ExternalBanner(): ReactNode {
	const [count, setCount] = useState(0)
	const theme = usePluxumUiTheme()
	const config = usePluginConfig('hello-ext')

	return (
		<div className="pluxum-hello-ext-banner p-3 flex items-center gap-3" data-ext-banner="true">
			<span>
				External Plugin Banner (theme=<strong data-ext-theme="true">{theme}</strong>, badge=
				{typeof config?.badge === 'string' ? config.badge : 'none'})
			</span>
			<span data-ext-count="true">{count}</span>
			<Button size="sm" data-ext-increment="true" onPress={() => setCount((prev) => prev + 1)}>
				Ext Increment
			</Button>
			<Link to="/hello-ext" data-ext-nav-link="true">
				Open /hello-ext
			</Link>
		</div>
	)
}

function ExternalListPage(props: WebPluginPageProps): ReactNode {
	const [noteCount, setNoteCount] = useState(0)

	return (
		<div className="pluxum-hello-ext-banner p-3 space-y-2" data-ext-list-page="true">
			<div className="flex items-center gap-2">
				<h2>Hello External Threads ({props.detailOpen ? 'detail open' : 'list only'})</h2>
				<Button size="sm" onPress={() => setNoteCount((c) => c + 1)}>
					Local list counter: {noteCount}
				</Button>
			</div>
			<p>
				<Link to="/hello-ext/t/42" data-ext-thread-link="42">
					Open Thread #42
				</Link>
			</p>
		</div>
	)
}

export default defineWebPlugin({
	slots: {
		'home.banner': ExternalBanner,
	},
	pages: [
		{
			path: '/hello-ext',
			list: true,
			nav: true,
			component: ExternalListPage,
		},
	],
})

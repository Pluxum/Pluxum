import {
	defineWebPlugin,
	useForum,
	usePluginConfig,
	type WebPluginPageProps,
} from '@pluxum/sdk/web'
import { Button, usePluxumUiTheme } from '@pluxum/ui'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { Link } from 'react-router'

function BuiltinBanner(): ReactNode {
	const forum = useForum()
	const config = usePluginConfig('hello-builtin')
	const theme = usePluxumUiTheme()
	const [clicks, setClicks] = useState(0)

	return (
		<div
			data-builtin-banner="true"
			className="rounded-lg border p-3"
			style={{ borderColor: 'var(--c-line)', background: 'var(--c-panel)' }}
		>
			<div className="flex items-center justify-between gap-2">
				<span>
					Built-in Plugin Banner ({typeof forum.name === 'string' ? forum.name : 'forum'}, theme=
					{theme}, badge={typeof config?.badge === 'string' ? config.badge : 'none'})
				</span>
				<Button size="sm" data-builtin-increment onPress={() => setClicks((c) => c + 1)}>
					Builtin clicks: {clicks}
				</Button>
			</div>
		</div>
	)
}

function BuiltinListPage(props: WebPluginPageProps): ReactNode {
	return (
		<div data-builtin-list-page="true" className="space-y-2 p-3">
			<h2>Hello Built-in Threads ({props.detailOpen ? 'detail open' : 'list only'})</h2>
			<ul className="list-disc pl-5">
				<li>
					<Link to="/hello-builtin/t/1" data-builtin-thread-link="1">
						Built-in Thread 1
					</Link>
				</li>
				<li>
					<Link to="/hello-builtin/t/2" data-builtin-thread-link="2">
						Built-in Thread 2
					</Link>
				</li>
			</ul>
		</div>
	)
}

export const helloBuiltinWebPlugin: ReturnType<typeof defineWebPlugin> = defineWebPlugin({
	slots: {
		'home.banner': BuiltinBanner,
	},
	pages: [
		{
			path: '/hello-builtin',
			list: true,
			nav: true,
			component: BuiltinListPage,
		},
	],
})

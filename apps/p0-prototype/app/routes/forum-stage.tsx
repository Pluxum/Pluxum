import { collectWebPluginPages, matchPluginPage } from '@pluxum/runtime/web'
import { WebPluginContext } from '@pluxum/sdk/web'
import { useContext, type ReactNode } from 'react'
import { Link, Outlet, useLocation } from 'react-router'

export default function ForumStage(): ReactNode {
	const { pathname } = useLocation()
	const { plugins, epoch } = useContext(WebPluginContext)
	const pages = collectWebPluginPages(plugins)
	const matched = matchPluginPage(pathname, pages)
	const stageDepth = matched?.detailThreadId ? '2' : '1'

	return (
		<main className="mx-auto max-w-4xl space-y-4 p-6" data-stage-depth={stageDepth}>
			<header
				className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3"
				style={{ borderColor: 'var(--c-line)', background: 'var(--c-panel)' }}
			>
				<div className="flex items-center gap-4">
					<Link to="/" className="font-semibold">
						Pluxum P0
					</Link>
					<nav className="flex items-center gap-3 text-sm">
						{pages
							.filter((entry) => entry.page.nav === true)
							.map((entry) => (
								<Link key={`${entry.pluginId}:${entry.page.path}`} to={entry.page.path}>
									{entry.pluginId} ({entry.page.path})
								</Link>
							))}
					</nav>
				</div>
				<span data-plugin-epoch={epoch} className="text-xs">
					Epoch #{epoch}
				</span>
			</header>
			<Outlet />
		</main>
	)
}

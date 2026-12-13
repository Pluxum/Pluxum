import { collectWebPluginPages, matchPluginPage } from '@pluxum/runtime/web'
import { PluginErrorBoundary, WebPluginContext, type WebPluginPageProps } from '@pluxum/sdk/web'
import { useContext, type ComponentType, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'

export default function PluginDispatchPage(): ReactNode {
	const { pathname } = useLocation()
	const { plugins } = useContext(WebPluginContext)
	const pages = collectWebPluginPages(plugins)
	const matched = matchPluginPage(pathname, pages)

	if (!matched || typeof matched.page.component !== 'function') {
		return (
			<section className="rounded-lg border p-4" data-not-found="true">
				<h2>Page not found</h2>
				<p>No plugin page matched {pathname}.</p>
			</section>
		)
	}

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- guarded typeof component === 'function'
	const PageComponent = matched.page.component as ComponentType<WebPluginPageProps>

	return (
		<div className="grid gap-4 md:grid-cols-2" data-matched-plugin={matched.pluginId}>
			<section
				key={matched.listPath ?? `${matched.pluginId}:${matched.page.path}`}
				data-list-pane={matched.pluginId}
				className="rounded-lg border p-3"
				style={{ borderColor: 'var(--c-line)', background: 'var(--c-panel)' }}
			>
				<PluginErrorBoundary pluginId={matched.pluginId}>
					<PageComponent
						params={matched.params}
						listPath={matched.listPath}
						detailOpen={matched.detailThreadId !== null}
					/>
				</PluginErrorBoundary>
			</section>
			{matched.detailThreadId !== null ? (
				<aside
					data-detail-pane={matched.detailThreadId}
					className="rounded-lg border p-3"
					style={{ borderColor: 'var(--c-accent)', background: 'var(--c-panel)' }}
				>
					<h2 className="font-semibold">Thread #{matched.detailThreadId}</h2>
					<p>Detail view opened alongside preserved list pane.</p>
					{matched.listPath ? (
						<Link to={matched.listPath} data-close-detail="true">
							Close thread #{matched.detailThreadId}
						</Link>
					) : null}
				</aside>
			) : null}
		</div>
	)
}

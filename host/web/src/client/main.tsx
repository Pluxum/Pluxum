import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'

// The forum frontend is the standalone React Router app in apps/web; this host page only points operators there.
function HostPlaceholder() {
	return (
		<main className="placeholder">
			<h1>Pluxum host</h1>
			<p className="summary">
				论坛前台是独立的 React Router 应用（<code>apps/web</code>），默认开发端口为{' '}
				<code>:3000</code>；本服务负责 API 与插件运行时管理。
			</p>
			<ul className="links">
				<li>
					<a href="/__pluxel/workbench">Workbench 管理台</a>
				</li>
				<li>
					<a href="/api/forum/ping">
						API 健康检查（<code>/api/forum/ping</code>）
					</a>
				</li>
			</ul>
		</main>
	)
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

createRoot(root).render(
	<StrictMode>
		<HostPlaceholder />
	</StrictMode>,
)

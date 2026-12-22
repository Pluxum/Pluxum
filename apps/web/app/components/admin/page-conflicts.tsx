import { Trans } from '@lingui/react/macro'
import { Notice } from '@pluxum/ui'

import type { PageConflict } from '../../lib/plugin-install'

/** Warns about a plugin's pages whose address something else already serves; nothing without any. */
export function PageConflicts({ conflicts }: { conflicts: readonly PageConflict[] }) {
	if (conflicts.length === 0) return null
	return (
		<Notice tone="warning">
			<p className="text-meta">
				<Trans>这些页面地址已被占用，可能打不开：</Trans>
			</p>
			<ul className="mt-1 text-meta">
				{conflicts.map(({ path, extId }) => (
					<li key={path} className="break-words">
						<span className="text-ink-strong font-mono">{path}</span>{' '}
						{extId === null ? <Trans>（站点自带页面）</Trans> : <Trans>（扩展 {extId}）</Trans>}
					</li>
				))}
			</ul>
		</Notice>
	)
}

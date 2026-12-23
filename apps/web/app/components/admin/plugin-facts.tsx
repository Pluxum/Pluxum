// What a plugin says about itself, as the market page and the install review show it.
import { Trans, useLingui } from '@lingui/react/macro'
import type { ReactNode } from 'react'

import type { PluginReviewCapabilities } from '../../lib/plugin-install'

/** One labelled fact of a `<dl>`. */
export function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
	return (
		<div className="min-w-0">
			<dt className="text-ink-faint text-micro">{label}</dt>
			<dd className="text-ink-strong text-meta break-words">{children}</dd>
		</div>
	)
}

export function Capabilities({ capabilities }: { capabilities: PluginReviewCapabilities | null }) {
	const { t } = useLingui()
	const declared = capabilities ?? {}
	const rows: ReadonlyArray<readonly [label: string, value: boolean | readonly string[]]> = [
		[t`数据库`, declared.database ?? false],
		[t`密钥`, declared.secrets ?? false],
		[t`文件存储`, declared.storage ?? false],
		[t`联网地址`, declared.network ?? []],
		[t`页面`, declared.pages ?? []],
		[t`界面插槽`, declared.slots ?? []],
		[t`权限`, declared.permissions ?? []],
		[t`事件`, declared.hooks ?? []],
	]
	const shown = rows.filter(([, value]) => (typeof value === 'boolean' ? value : value.length > 0))
	if (shown.length === 0) {
		return (
			<p className="text-ink-weak text-meta">
				<Trans>没有声明任何能力。</Trans>
			</p>
		)
	}
	return (
		<dl className="divide-line-soft border-line-soft divide-y rounded-[2px] border">
			{shown.map(([label, value]) => (
				<div key={label} className="flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 text-meta">
					<dt className="text-ink-weak w-24 shrink-0">{label}</dt>
					<dd className="text-ink-strong min-w-0 flex-1 break-words">
						{typeof value === 'boolean' ? (
							<Trans>使用</Trans>
						) : (
							<span className="font-mono">{value.join(', ')}</span>
						)}
					</dd>
				</div>
			))}
		</dl>
	)
}

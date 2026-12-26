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

type CapabilityRow = readonly [label: string, value: boolean | readonly string[]]

const NO_ROWS: readonly CapabilityRow[] = []

const isDeclared = ([, value]: CapabilityRow) =>
	typeof value === 'boolean' ? value : value.length > 0

function CapabilityList({ rows }: { rows: readonly CapabilityRow[] }) {
	return (
		<dl className="divide-line-soft border-line-soft divide-y rounded-[2px] border">
			{rows.map(([label, value]) => (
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

/** What a plugin declares. Names only a developer reads are folded away, `technical` ones too. */
export function Capabilities({
	capabilities,
	technical = NO_ROWS,
}: {
	capabilities: PluginReviewCapabilities | null
	technical?: readonly CapabilityRow[]
}) {
	const { t } = useLingui()
	const declared = capabilities ?? {}
	const all: readonly CapabilityRow[] = [
		[t`数据库`, declared.database ?? false],
		[t`密钥`, declared.secrets ?? false],
		[t`文件存储`, declared.storage ?? false],
		[t`联网地址`, declared.network ?? []],
		[t`页面`, declared.pages ?? []],
		[t`权限`, declared.permissions ?? []],
	]
	const internal: readonly CapabilityRow[] = [
		[t`界面插槽`, declared.slots ?? []],
		[t`事件`, declared.hooks ?? []],
	]
	const rows = all.filter(isDeclared)
	const folded = [...technical, ...internal].filter(isDeclared)
	return (
		<div className="flex flex-col gap-2">
			{rows.length === 0 && !internal.some(isDeclared) && (
				<p className="text-ink-weak text-meta">
					<Trans>没有声明任何能力。</Trans>
				</p>
			)}
			{rows.length > 0 && <CapabilityList rows={rows} />}
			{folded.length > 0 && (
				<details>
					<summary className="text-ink-weak hover:text-ink-strong mb-2 cursor-pointer text-meta select-none">
						<Trans>技术细节</Trans>
					</summary>
					<CapabilityList rows={folded} />
				</details>
			)}
		</div>
	)
}

import { Trans, useLingui } from '@lingui/react/macro'
import { ArrowUpCircle, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Button, ButtonLink, ConfirmDialog, Tag, Timestamp } from '@pluxum/ui'

import { mutateAdminRuntimeJson, type AdminInstalledPlugin } from '../../lib/admin-p4'
import { describeInstallFailure } from '../../lib/plugin-install'

type Change = { readonly kind: 'switch'; readonly version: string } | { readonly kind: 'uninstall' }

/** Package, kept versions, upgrade and removal of a plugin that came from npm. */
export function InstalledVersions({
	pluginId,
	installed,
	onChanged,
	onSudoRequired,
}: {
	pluginId: string
	installed: AdminInstalledPlugin
	/** The change went through; `message` says what happened. */
	onChanged: (message: string, uninstalled: boolean) => Promise<void>
	onSudoRequired: () => void
}) {
	const { t, i18n } = useLingui()
	const [change, setChange] = useState<Change | null>(null)
	const { packageName, versions } = installed

	const apply = async () => {
		if (change === null) return
		const path = `/admin/plugins/${encodeURIComponent(pluginId)}`
		const result =
			change.kind === 'switch'
				? await mutateAdminRuntimeJson(`${path}/rollback`, {
						method: 'POST',
						body: JSON.stringify({ version: change.version }),
					})
				: await mutateAdminRuntimeJson(path, { method: 'DELETE' })
		if (!result.ok) {
			if (result.sudoRequired) onSudoRequired()
			throw new Error(describeInstallFailure(result, i18n))
		}
		await onChanged(
			change.kind === 'switch' ? t`已切换到 v${change.version}` : t`插件 ${pluginId} 已卸载`,
			change.kind === 'uninstall',
		)
	}

	return (
		<div className="border-line-soft flex flex-col gap-2 border-t pt-4">
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-ink-strong text-meta font-bold">
					<Trans>已安装的版本</Trans>
				</span>
				<a
					href={`https://www.npmjs.com/package/${packageName}`}
					target="_blank"
					rel="noreferrer"
					className="text-ink-weak hover:text-accent min-w-0 truncate font-mono text-meta underline"
				>
					{packageName}
				</a>
				<div className="ml-auto flex items-center gap-1.5">
					<ButtonLink
						to={`/admin/plugins/install?name=${encodeURIComponent(packageName)}`}
						size="sm"
						tone="secondary"
					>
						<ArrowUpCircle aria-hidden size={13} />
						<Trans>安装新版本</Trans>
					</ButtonLink>
					<Button
						type="button"
						size="sm"
						tone="ghost"
						onPress={() => setChange({ kind: 'uninstall' })}
					>
						<Trash2 aria-hidden size={13} />
						<Trans>卸载</Trans>
					</Button>
				</div>
			</div>
			<ul className="divide-line-soft border-line-soft divide-y rounded-[2px] border">
				{versions.map((entry) => (
					<li
						key={entry.version}
						className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
					>
						<div className="flex items-center gap-2">
							<span className="text-ink-strong font-mono text-meta">v{entry.version}</span>
							{entry.active && (
								<Tag tone="success">
									<Trans>当前</Trans>
								</Tag>
							)}
							<span className="text-ink-faint text-micro">
								<Timestamp iso={entry.installedAt} />
							</span>
						</div>
						{!entry.active && (
							<Button
								type="button"
								size="sm"
								tone="ghost"
								onPress={() => setChange({ kind: 'switch', version: entry.version })}
							>
								<Trans>切换到此版本</Trans>
							</Button>
						)}
					</li>
				))}
			</ul>

			<ConfirmDialog
				isOpen={change?.kind === 'switch'}
				onOpenChange={(open) => {
					if (!open) setChange(null)
				}}
				title={change?.kind === 'switch' ? t`切换到 v${change.version}？` : ''}
				body={<Trans>只切换代码。数据库保持现状，新版本做过的改动不会撤销。</Trans>}
				confirmLabel={t`切换`}
				confirmTone="primary"
				onConfirm={apply}
			/>
			<ConfirmDialog
				isOpen={change?.kind === 'uninstall'}
				onOpenChange={(open) => {
					if (!open) setChange(null)
				}}
				title={t`卸载插件 ${pluginId}？`}
				body={<Trans>会删除所有版本的代码。数据表、配置和密钥保留，重新安装后可继续使用。</Trans>}
				confirmLabel={t`卸载`}
				onConfirm={apply}
			/>
		</div>
	)
}

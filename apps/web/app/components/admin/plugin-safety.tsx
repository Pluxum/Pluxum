import { Trans, useLingui } from '@lingui/react/macro'
import { ShieldAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Button, Notice, Panel, SectionLabel, Timestamp } from '@pluxum/ui'

import { mutateAdminRuntimeJson } from '../../lib/admin-p4'
import { localizedTitle } from '../../lib/plugin-install'
import {
	ADVISORY_LEVELS,
	type PluginAdvisory,
	type PluginAlert,
	type PluginSafety,
} from '../../lib/plugin-safety'
import { StageLink } from '../stage/stage'

function AdvisoryText({
	advisory,
	unaffected,
}: {
	advisory: PluginAdvisory
	unaffected: string | undefined
}) {
	const { i18n } = useLingui()
	const reason = localizedTitle(advisory.reason, i18n.locale)
	const { fixedIn, replacement } = advisory
	return (
		<>
			<p className="font-bold">
				{i18n._(ADVISORY_LEVELS[advisory.level].label)}{' '}
				<span className="font-mono font-normal">{advisory.versions}</span>
			</p>
			{reason && <p className="text-meta break-words">{reason}</p>}
			{unaffected !== undefined ? (
				<p className="text-meta">
					<Trans>v{unaffected} 不受影响。</Trans>
				</p>
			) : (
				fixedIn && (
					<p className="text-meta">
						<Trans>v{fixedIn} 已修复，请升级。</Trans>
					</p>
				)
			)}
			{replacement && (
				<p className="text-meta">
					<Trans>
						可以换用 <span className="font-mono">{replacement}</span>。
					</Trans>
				</p>
			)}
			<p className="text-ink-weak text-micro">
				{advisory.url ? (
					<a href={advisory.url} target="_blank" rel="noreferrer" className="underline">
						{advisory.id}
					</a>
				) : (
					advisory.id
				)}
			</p>
		</>
	)
}

/** What a plugin that ran and was then recalled may have done already. */
function AfterQuarantine() {
	return (
		<p className="text-meta">
			<Trans>
				已自动停用，数据保留。它运行时能读到站点的全部数据和密钥：请重启 Pluxum
				清除内存中的代码，并更换数据库密码、存储和登录等密钥。
			</Trans>
		</p>
	)
}

/** Every recall of one release, worst first; nothing without any. */
export function Advisories({
	advisories,
	quarantined = false,
	unaffected,
}: {
	advisories: readonly PluginAdvisory[]
	quarantined?: boolean
	/** The version on show, when these recalls are only about others. */
	unaffected?: string
}) {
	return advisories.map((advisory) => (
		<Notice
			key={advisory.id}
			tone={
				advisory.level === 'abandoned' || unaffected !== undefined
					? 'info'
					: advisory.level === 'vulnerable'
						? 'warning'
						: 'danger'
			}
			icon={ShieldAlert}
		>
			<AdvisoryText advisory={advisory} unaffected={unaffected} />
			{advisory.level === 'malicious' && quarantined && <AfterQuarantine />}
		</Notice>
	))
}

/** Stands above every page of /admin while an installed plugin is recalled as malicious. */
export function MaliciousPlugins({ alerts }: { alerts: readonly PluginAlert[] }) {
	const { i18n } = useLingui()
	const malicious = alerts.filter(({ advisory }) => advisory.level === 'malicious')
	if (malicious.length === 0) return null
	return (
		<Notice tone="danger" icon={ShieldAlert} className="mb-4">
			<ul className="flex flex-col gap-1">
				{malicious.map(({ pluginId, title, version, quarantined, advisory }) => {
					const name = localizedTitle(title, i18n.locale) ?? pluginId
					return (
						<li key={`${pluginId} ${advisory.id}`} className="flex flex-wrap gap-x-2">
							<span className="font-bold">
								{quarantined ? (
									<Trans>
										插件 {name} v{version} 被确认为恶意插件，已停用
									</Trans>
								) : (
									<Trans>
										插件 {name} v{version} 被确认为恶意插件，仍在使用
									</Trans>
								)}
							</span>
							<StageLink
								to={`/admin/plugins?plugin=${encodeURIComponent(pluginId)}`}
								className="underline"
							>
								<Trans>查看处理办法</Trans>
							</StageLink>
						</li>
					)
				})}
			</ul>
		</Notice>
	)
}

/** State of the safety list, and whether it may stop plugins. Nothing on a host without a list. */
export function SafetyListPanel({
	list,
	unlocked,
	unlockButton,
	onChanged,
}: {
	list: PluginSafety['list']
	/** The admin re-authenticated recently. */
	unlocked: boolean
	unlockButton: ReactNode
	/** Plugins may have been stopped or started; `message` says what the admin did. */
	onChanged: (message: string) => Promise<void>
}) {
	const { t } = useLingui()
	const [pending, setPending] = useState<'check' | 'toggle' | null>(null)
	const [error, setError] = useState<string | null>(null)
	if (list === null) return null
	const { autoDisable, checkedAt, expired, issuedAt } = list

	const send = async (action: 'check' | 'toggle', message: string) => {
		setPending(action)
		setError(null)
		const result =
			action === 'check'
				? await mutateAdminRuntimeJson('/admin/plugin-safety/check', { method: 'POST' })
				: await mutateAdminRuntimeJson('/admin/plugin-safety', {
						method: 'PUT',
						body: JSON.stringify({ autoDisable: !autoDisable }),
					})
		if (result.ok) await onChanged(message)
		else setError(result.sudoRequired ? t`请先验证身份，再重试` : result.message)
		setPending(null)
	}

	return (
		<Panel className="border-line-soft flex flex-col gap-3 border px-5 py-4">
			<div className="flex flex-wrap items-center gap-2">
				<SectionLabel>
					<Trans>安全清单</Trans>
				</SectionLabel>
				<span className="text-ink-weak mr-auto text-meta">
					{issuedAt === null ? (
						<Trans>还没有取到</Trans>
					) : (
						<Trans>
							发布于 <Timestamp iso={issuedAt} />
						</Trans>
					)}
					{checkedAt !== null && (
						<>
							{' · '}
							<Trans>
								检查于 <Timestamp iso={checkedAt} />
							</Trans>
						</>
					)}
				</span>
				<Button
					type="button"
					size="sm"
					tone="ghost"
					isPending={pending === 'check'}
					isDisabled={pending !== null}
					onPress={() => void send('check', t`已检查安全清单`)}
				>
					<Trans>立即检查</Trans>
				</Button>
			</div>
			{list.error !== null && (
				<Notice tone="warning">
					<span className="text-meta break-words">
						<Trans>上次检查失败，仍在使用已有的清单：{list.error}</Trans>
					</span>
				</Notice>
			)}
			{expired && (
				<Notice tone="warning">
					<span className="text-meta">
						<Trans>清单已过期，可能漏掉最近召回的插件。</Trans>
					</span>
				</Notice>
			)}
			<div className="flex flex-wrap items-center gap-2 text-meta">
				<p className="text-ink-weak mr-auto min-w-0 flex-1 basis-72">
					{autoDisable ? (
						<Trans>已安装的插件被确认为恶意时，会自动停用并保留数据。</Trans>
					) : (
						<Trans>已关闭自动停用：恶意插件只会提示，会继续运行。</Trans>
					)}
				</p>
				{!unlocked && unlockButton}
				<Button
					type="button"
					size="sm"
					tone={autoDisable ? 'secondary' : 'primary'}
					isPending={pending === 'toggle'}
					isDisabled={!unlocked || pending !== null}
					onPress={() => void send('toggle', autoDisable ? t`已关闭自动停用` : t`已开启自动停用`)}
				>
					{autoDisable ? <Trans>关闭自动停用</Trans> : <Trans>开启自动停用</Trans>}
				</Button>
			</div>
			{error !== null && (
				<Notice tone="danger" animate>
					{error}
				</Notice>
			)}
		</Panel>
	)
}

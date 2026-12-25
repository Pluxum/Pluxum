import { pickLocalizedString } from '@pluxum/domain'
import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { Notice, Panel, Tag, type NoticeTone, type TagTone } from '@pluxum/ui'

import type { Advisory, Capabilities as Declared, CatalogEntry, Finding } from '../contract.ts'
import type { AdvisoryLevel, FindingCode } from '../shared.ts'

export function localized(text: Readonly<Record<string, string>>, locale: string): string {
	return pickLocalizedString(text, locale) ?? ''
}

export const LEVELS: Readonly<
	Record<AdvisoryLevel, Readonly<{ label: MessageDescriptor; tone: TagTone; notice: NoticeTone }>>
> = {
	abandoned: { label: msg`已停止维护`, tone: 'neutral', notice: 'info' },
	vulnerable: { label: msg`有安全漏洞`, tone: 'warning', notice: 'warning' },
	blocked: { label: msg`已禁止安装`, tone: 'danger', notice: 'danger' },
	malicious: { label: msg`恶意插件`, tone: 'danger', notice: 'danger' },
}

/** What forums that follow the safety list do about each level. */
export const LEVEL_EFFECTS: Readonly<Record<AdvisoryLevel, MessageDescriptor>> = {
	abandoned: msg`仅提示`,
	vulnerable: msg`警告并建议升级`,
	blocked: msg`禁止新装与升级`,
	malicious: msg`禁止安装并自动停用`,
}

const FINDINGS: Readonly<Record<FindingCode, MessageDescriptor>> = {
	'invalid-package': msg`安装包有问题`,
	'no-provenance': msg`没有来源证明`,
	'plugin-id-changed': msg`插件 ID 变了`,
	'has-links': msg`安装包里有链接文件`,
	'first-release': msg`首次上架`,
	'repository-changed': msg`换了仓库或主人`,
	'publisher-changed': msg`换了发布账号`,
	'new-network': msg`新增联网地址`,
	'new-capability': msg`新增能力`,
	'new-browser-code': msg`新增访客浏览器代码`,
	'destructive-sql': msg`有可能丢数据的 SQL`,
	vulnerability: msg`OSV 漏洞库有记录`,
}

export const findingText = (i18n: I18n, { code, detail }: Finding): string =>
	detail === undefined ? i18n._(FINDINGS[code]) : `${i18n._(FINDINGS[code])}: ${detail}`

/** What there is to know about a version before installing it. */
export function Marks({
	entry,
}: {
	entry: Pick<CatalogEntry, 'reviewed' | 'advisory'> & Partial<Pick<CatalogEntry, 'deprecated'>>
}) {
	const { i18n } = useLingui()
	return (
		<>
			{entry.reviewed && (
				<Tag tone="success">
					<Trans>已审核</Trans>
				</Tag>
			)}
			{entry.advisory !== null && (
				<Tag tone={LEVELS[entry.advisory].tone}>{i18n._(LEVELS[entry.advisory].label)}</Tag>
			)}
			{entry.deprecated != null && (
				<Tag tone="warning">
					<Trans>作者已弃用</Trans>
				</Tag>
			)}
		</>
	)
}

export function AdvisoryNotice({
	advisory,
	unaffected,
}: {
	advisory: Advisory
	/** The version on show, when this recall is only about others. */
	unaffected?: string | undefined
}) {
	const { i18n } = useLingui()
	const { versions, fixedIn, replacement } = advisory
	return (
		<Notice tone={unaffected === undefined ? LEVELS[advisory.level].notice : 'info'}>
			<p className="font-bold">
				{i18n._(LEVELS[advisory.level].label)}{' '}
				<span className="font-mono font-normal">{versions}</span>
			</p>
			<p className="text-meta break-words">{localized(advisory.reason, i18n.locale)}</p>
			{unaffected !== undefined ? (
				<p className="text-meta">
					<Trans>v{unaffected} 不受影响。</Trans>
				</p>
			) : (
				fixedIn !== undefined && (
					<p className="text-meta">
						<Trans>v{fixedIn} 已修复，请升级。</Trans>
					</p>
				)
			)}
			{replacement !== undefined && (
				<p className="text-meta">
					<Trans>
						可以换用 <span className="font-mono">{replacement}</span>。
					</Trans>
				</p>
			)}
			{advisory.url !== undefined && (
				<a href={advisory.url} target="_blank" rel="noreferrer" className="text-meta underline">
					{advisory.id}
				</a>
			)}
		</Notice>
	)
}

export function Capabilities({ declared }: { declared: Declared }) {
	const { t } = useLingui()
	const rows: ReadonlyArray<readonly [string, boolean | readonly string[]]> = [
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
		<Panel>
			<dl className="divide-line-soft divide-y">
				{shown.map(([label, value]) => (
					<div
						key={label}
						className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5 px-4 py-2.5 text-meta"
					>
						<dt className="text-ink-weak w-20 shrink-0">{label}</dt>
						<dd className="text-ink-strong min-w-0 flex-1">
							{typeof value === 'boolean' ? (
								<Trans>使用</Trans>
							) : (
								<ul className="flex flex-wrap gap-1.5">
									{value.map((item) => (
										<li
											key={item}
											className="bg-control rounded-[2px] px-1.5 py-0.5 font-mono break-all"
										>
											{item}
										</li>
									))}
								</ul>
							)}
						</dd>
					</div>
				))}
			</dl>
		</Panel>
	)
}

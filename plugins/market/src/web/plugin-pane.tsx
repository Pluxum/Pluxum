// One plugin of the market, open beside the catalogue.
import { Trans, useLingui } from '@lingui/react/macro'
import { useViewer, type WebPluginPageDetailProps } from '@pluxum/sdk/web'
import {
	Button,
	ButtonLink,
	Crumbs,
	DialogModal,
	FormError,
	Notice,
	PageHeader,
	Panel,
	postExtJson,
	SectionLabel,
	Tag,
	Timestamp,
} from '@pluxum/ui'
import { ChevronRight, CodeXml, Flag, Package, Plug, X } from 'lucide-react'
import { useState } from 'react'

import type { PluginDetail, PluginReadme } from '../contract.ts'
import { EXT_ID, REPORT_MAX } from '../shared.ts'
import { Badge, GithubMark, NpmMark } from './badges.tsx'
import { CopyBar } from './copy.tsx'
import { AdvisoryNotice, Capabilities, localized, Marks } from './labels.tsx'

/** What the catalogue tells the plugin open beside it. */
export type CatalogContext = Readonly<{ closeHref: string }>

/** `readme` is `null` when it could not be read. */
export type PluginPageData = PluginDetail & Readonly<{ readme: PluginReadme | null }>

/** What is read, as opposed to the facts at its side: a line that stays readable, centred. */
const MAIN_COLUMN = 'mx-auto w-full min-w-0 max-w-[64rem]'

/** Versions shown before the rest is folded away. */
const VERSIONS_SHOWN = 5

export function PluginPane({
	data,
	context,
}: WebPluginPageDetailProps<PluginPageData, CatalogContext>) {
	const { i18n, t } = useLingui()
	const { version, readme } = data
	const title = localized(data.title, i18n.locale) || data.id
	const closeHref = context?.closeHref ?? '/market'
	return (
		<>
			{/* Wide screens have the catalogue beside it and a way to close; a phone has a way back. */}
			<Crumbs
				className="mb-2 lg:hidden"
				items={[{ label: t`插件市场`, to: closeHref }, { label: title }]}
			/>
			<PageHeader
				title={title}
				actions={
					<>
						<ReportButton id={data.id} />
						<ButtonLink
							to={closeHref}
							tone="ghost"
							aria-label={t`关闭`}
							title={t`关闭`}
							className="button--icon-only max-lg:hidden"
						>
							<X aria-hidden />
						</ButtonLink>
					</>
				}
			/>
			<div className="@container/plugin">
				{/* One column in reading order. With room, where it is from and its versions stand at the right
				edge, and the rest is centred in what is left. */}
				<div className="grid grid-cols-1 gap-6 @3xl/plugin:gap-x-10 @3xl/plugin:grid-cols-[minmax(0,1fr)_18rem] @3xl/plugin:grid-rows-[auto_1fr]">
					<div className={`flex flex-col gap-6 ${MAIN_COLUMN}`}>
						<div className="flex flex-col gap-3">
							{data.description !== '' && (
								<p className="text-ink-strong text-heading break-words">{data.description}</p>
							)}
							<div className="text-ink-weak flex flex-wrap items-center gap-2.5 text-meta">
								<span>v{version}</span>
								{!data.reviewed && (
									<Tag>
										<Trans>未经人工审核</Trans>
									</Tag>
								)}
								<Marks entry={data} />
								{data.hasBrowserCode && (
									<Tag icon={CodeXml}>
										<Trans>含前端代码</Trans>
									</Tag>
								)}
								{data.publishedAt !== null && <Timestamp iso={data.publishedAt} />}
							</div>
							{data.advisories.map((advisory) => (
								<AdvisoryNotice
									key={advisory.id}
									advisory={advisory}
									unaffected={advisory.affectsCurrent ? undefined : version}
								/>
							))}
							{data.deprecated !== null && <Notice tone="warning">{data.deprecated}</Notice>}
						</div>
						<section>
							<SectionLabel>
								<Trans>安装</Trans>
							</SectionLabel>
							<CopyBar name={data.package} />
						</section>
						<section>
							<SectionLabel>
								<Trans>能力声明</Trans>
							</SectionLabel>
							<Capabilities declared={data.capabilities} />
						</section>
					</div>
					<div className="flex min-w-0 flex-col gap-6 @3xl/plugin:sticky @3xl/plugin:row-span-2 @3xl/plugin:self-start @3xl/plugin:overflow-y-auto @3xl/plugin:overscroll-contain @3xl/plugin:max-lg:top-[calc(var(--h-bar)+1.25rem)] @3xl/plugin:max-lg:max-h-[calc(100dvh-var(--h-bar)-2.5rem)] @3xl/plugin:lg:top-[calc(var(--h-pane-bar)+1.25rem)] @3xl/plugin:lg:max-h-[calc(100dvh-var(--h-pane-bar)-2.5rem)]">
						<section>
							<SectionLabel>
								<Trans>来源</Trans>
							</SectionLabel>
							<Source plugin={data} />
						</section>
						<section>
							<SectionLabel>
								<Trans>版本</Trans>
							</SectionLabel>
							<Versions versions={data.versions} />
						</section>
					</div>
					{readme !== null && readme.html !== null && (
						<Readme html={readme.html} truncated={readme.truncated} url={data.repositoryUrl} />
					)}
				</div>
			</div>
		</>
	)
}

function Source({ plugin }: { plugin: PluginDetail }) {
	const { i18n } = useLingui()
	const { version, engine, repositoryUrl } = plugin
	const github = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(repositoryUrl)?.[1]
	return (
		<ul className="flex flex-wrap gap-2">
			<li className="flex max-w-full">
				<Badge
					icon={github === undefined ? <CodeXml aria-hidden size={13} /> : <GithubMark />}
					label={github === undefined ? <Trans>源代码</Trans> : 'GitHub'}
					href={repositoryUrl}
				>
					{github ?? repositoryUrl.replace(/^https?:\/\//, '')}
				</Badge>
			</li>
			<li className="flex max-w-full">
				<Badge
					icon={<NpmMark />}
					label="npm"
					href={`https://www.npmjs.com/package/${plugin.package}/v/${version}`}
				>
					v{version}
				</Badge>
			</li>
			<li className="flex max-w-full">
				<Badge icon={<Package aria-hidden size={13} />} label={<Trans>体积</Trans>}>
					{formatBytes(plugin.totalBytes, i18n.locale)}
				</Badge>
			</li>
			{engine !== null && (
				<li className="flex max-w-full">
					<Badge icon={<Plug aria-hidden size={13} />} label={<Trans>插件 API</Trans>}>
						{engine}
					</Badge>
				</li>
			)}
		</ul>
	)
}

function Versions({ versions }: Pick<PluginDetail, 'versions'>) {
	const [all, setAll] = useState(false)
	const count = versions.length
	return (
		<Panel className="overflow-hidden">
			<ul className="divide-line-soft max-h-96 divide-y overflow-y-auto">
				{(all ? versions : versions.slice(0, VERSIONS_SHOWN)).map((entry) => (
					<li key={entry.version} className="flex flex-wrap items-center gap-2 px-4 py-2">
						<span className="text-ink-strong">v{entry.version}</span>
						<Marks entry={entry} />
						{entry.publishedAt !== null && (
							<Timestamp iso={entry.publishedAt} className="text-ink-faint ml-auto text-micro" />
						)}
					</li>
				))}
			</ul>
			{!all && count > VERSIONS_SHOWN && (
				<button
					type="button"
					onClick={() => setAll(true)}
					className="border-line-soft text-ink-weak hover:bg-hover hover:text-ink-strong active:bg-pressed w-full cursor-pointer border-t px-4 py-2 text-meta -outline-offset-2 transition-colors"
				>
					<Trans>全部 {count} 个版本</Trans>
				</button>
			)}
		</Panel>
	)
}

/** The package's README, open until the reader folds it. `html` is filtered by the server. */
function Readme({ html, truncated, url }: { html: string; truncated: boolean; url: string }) {
	return (
		<details open className={`group/readme bg-panel self-start rounded-[2px] ${MAIN_COLUMN}`}>
			<summary className="hover:bg-hover active:bg-pressed flex cursor-pointer list-none items-center gap-2 px-4 py-3 -outline-offset-2 transition-colors [&::-webkit-details-marker]:hidden">
				<ChevronRight
					aria-hidden
					size={14}
					className="text-ink-weak shrink-0 transition-transform group-open/readme:rotate-90"
				/>
				<h2 className="section-label">README</h2>
			</summary>
			<div className="border-line-soft border-t px-4 py-4 sm:px-5">
				<div className="post-body" dangerouslySetInnerHTML={{ __html: html }} />
				{truncated && (
					<p className="border-line-soft mt-4 border-t pt-3 text-meta">
						<a href={url} target="_blank" rel="noreferrer nofollow" className="underline">
							<Trans>内容过长，到仓库查看完整 README</Trans>
						</a>
					</p>
				)}
			</div>
		</details>
	)
}

// The same units as the host's formatBytes, which a plugin's page cannot import.
function formatBytes(bytes: number, locale: string): string {
	const [value, unit] =
		bytes < 1024
			? [bytes, 'B']
			: bytes < 1024 * 1024
				? [bytes / 1024, 'KiB']
				: [bytes / (1024 * 1024), 'MiB']
	return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} ${unit}`
}

function ReportButton({ id }: { id: string }) {
	const { t, i18n } = useLingui()
	const viewer = useViewer()
	const [open, setOpen] = useState(false)
	const [reason, setReason] = useState('')
	const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle')
	const [error, setError] = useState<string>()
	if (!viewer?.user) return null

	// Closing drops what was typed; it waits for a report that is still being sent.
	const changeOpen = (next: boolean) => {
		if (!next && state === 'busy') return
		setOpen(next)
		if (next) return
		setReason('')
		setError(undefined)
	}
	const send = async () => {
		setState('busy')
		setError(undefined)
		try {
			await postExtJson(EXT_ID, 'report', { id, reason: reason.trim() }, { i18n })
			setState('sent')
			setOpen(false)
			setReason('')
			setError(undefined)
		} catch (caught) {
			setState('idle')
			setError(caught instanceof Error ? caught.message : String(caught))
		}
	}
	return (
		<>
			<span role="status" className={state === 'sent' ? 'text-ink-weak text-meta' : 'sr-only'}>
				{state === 'sent' && <Trans>举报已提交</Trans>}
			</span>
			<Button
				type="button"
				tone="ghost"
				size="sm"
				isDisabled={state === 'sent'}
				onPress={() => setOpen(true)}
			>
				<Flag aria-hidden size={14} />
				{state === 'sent' ? <Trans>已举报</Trans> : <Trans>举报</Trans>}
			</Button>
			<DialogModal
				isOpen={open}
				onOpenChange={changeOpen}
				title={<Trans>举报插件</Trans>}
				footer={
					<>
						<Button tone="ghost" isDisabled={state === 'busy'} onPress={() => changeOpen(false)}>
							<Trans>取消</Trans>
						</Button>
						<Button
							tone="danger"
							isPending={state === 'busy'}
							isDisabled={reason.trim() === ''}
							onPress={() => void send()}
						>
							<Trans>提交举报</Trans>
						</Button>
					</>
				}
			>
				<textarea
					value={reason}
					onChange={(event) => setReason(event.currentTarget.value)}
					maxLength={REPORT_MAX}
					rows={4}
					aria-label={t`举报理由`}
					placeholder={t`请描述具体问题`}
					className="input border-line bg-page text-ink-strong focus:border-accent h-auto w-full border py-2 outline-none"
				/>
				<FormError message={error} />
			</DialogModal>
		</>
	)
}

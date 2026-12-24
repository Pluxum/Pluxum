import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import {
	defineWebPluginPage,
	useViewer,
	type WebPluginPageLoaderArgs,
	type WebPluginPageProps,
} from '@pluxum/sdk/web'
import {
	Button,
	ButtonLink,
	Crumbs,
	DialogModal,
	EmptyState,
	FormError,
	Notice,
	PageHeader,
	Pager,
	PaneBar,
	Panel,
	postExtJson,
	SectionLabel,
	StageLink,
	Tag,
	Timestamp,
	useStageNavigate,
} from '@pluxum/ui'
import { Blocks, Flag, Plus, ShieldCheck } from 'lucide-react'
import { useState } from 'react'

import type { Catalog, CatalogEntry, PluginDetail } from '../contract.ts'
import { EXT_ID, REPORT_MAX } from '../shared.ts'
import { CopyButton, CopyPackageIcon } from './copy.tsx'
import { AdvisoryNotice, Capabilities, LEVELS, localized } from './labels.tsx'

type CatalogData = Catalog & Readonly<{ q: string; page: number }>

export const catalogPage = defineWebPluginPage<CatalogData>({
	path: '/market',
	nav: true,
	loader: async ({ api, url, page }: WebPluginPageLoaderArgs) => {
		const q = (url.searchParams.get('q') ?? '').slice(0, 100)
		const query = new URLSearchParams({ q, page: String(page) })
		const found = api.orThrow(await api.call<Catalog>(`/ext/${EXT_ID}/search?${query}`))
		return { title: msg`插件市场`, data: { ...found, q, page } }
	},
	component: CatalogPage,
})

export const pluginPage = defineWebPluginPage<PluginDetail>({
	path: '/market/p/:id',
	nav: true,
	loader: async ({ api, params, i18n }) => {
		const id = encodeURIComponent(params.id ?? '')
		const plugin = api.orThrow(await api.call<PluginDetail>(`/ext/${EXT_ID}/plugin?id=${id}`))
		return {
			title: localized(plugin.title, i18n.locale) || plugin.id,
			description: plugin.description,
			data: plugin,
		}
	},
	component: PluginPage,
})

function CatalogPage({ data }: WebPluginPageProps<CatalogData>) {
	const { t } = useLingui()
	const navigate = useStageNavigate()
	return (
		<>
			<PageHeader
				title={t`插件市场`}
				actions={
					<>
						{data.waiting !== undefined && (
							<ButtonLink to="/admin/market/review" tone="secondary" size="sm">
								<ShieldCheck aria-hidden size={14} />
								<Trans>插件审核</Trans>
								{data.waiting > 0 && (
									<Tag tone="warning">
										<Trans>{data.waiting} 项待处理</Trans>
									</Tag>
								)}
							</ButtonLink>
						)}
						<ButtonLink to="/market/submit" tone="secondary" size="sm">
							<Plus aria-hidden size={14} />
							<Trans>上架插件</Trans>
						</ButtonLink>
					</>
				}
			/>
			<form
				role="search"
				className="mb-4 flex gap-2"
				onSubmit={(event) => {
					event.preventDefault()
					const value = new FormData(event.currentTarget).get('q')
					const q = typeof value === 'string' ? value.trim() : ''
					void navigate(q === '' ? '/market' : `/market?q=${encodeURIComponent(q)}`)
				}}
			>
				<input
					key={data.q}
					type="search"
					name="q"
					defaultValue={data.q}
					maxLength={100}
					aria-label={t`搜索插件`}
					placeholder={t`搜索插件`}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 border outline-none"
				/>
				<Button type="submit" tone="primary">
					<Trans>搜索</Trans>
				</Button>
				{data.q !== '' && (
					<ButtonLink to="/market" tone="ghost">
						<Trans>清除</Trans>
					</ButtonLink>
				)}
			</form>
			{data.items.length === 0 ? (
				<EmptyState icon={Blocks} title={data.q === '' ? t`还没有插件` : t`没有找到插件`} />
			) : (
				<Panel as="ul" className="divide-line-soft divide-y">
					{data.items.map((entry) => (
						<CatalogRow key={entry.id} entry={entry} />
					))}
				</Panel>
			)}
			<Pager page={data.page} pageSize={data.pageSize} total={data.total} />
		</>
	)
}

function Marks({ entry }: { entry: CatalogEntry }) {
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
			{entry.deprecated !== null && (
				<Tag tone="warning">
					<Trans>作者已弃用</Trans>
				</Tag>
			)}
		</>
	)
}

function CatalogRow({ entry }: { entry: CatalogEntry }) {
	const { i18n } = useLingui()
	return (
		<li className="hover:bg-hover relative px-4 py-3 transition-colors">
			<div className="flex flex-wrap items-center gap-2">
				{/* The link's box covers the row, so the whole row is clickable. */}
				<StageLink
					to={`/market/p/${encodeURIComponent(entry.id)}`}
					className="text-ink-strong font-bold after:absolute after:inset-0"
				>
					{localized(entry.title, i18n.locale) || entry.id}
				</StageLink>
				<span className="text-ink-weak text-meta">v{entry.version}</span>
				<Marks entry={entry} />
				{entry.publishedAt !== null && (
					<Timestamp iso={entry.publishedAt} className="text-ink-faint ml-auto text-micro" />
				)}
			</div>
			{entry.description !== '' && (
				<p className="text-ink mt-0.5 break-words">{entry.description}</p>
			)}
			<div className="flex items-center gap-1">
				{/* Above the row's link, so the name can be selected without opening the page. */}
				<span className="text-ink-weak relative z-10 font-mono text-micro break-all select-all">
					{entry.package}
				</span>
				<CopyPackageIcon name={entry.package} />
			</div>
		</li>
	)
}

function PluginPage({ data }: WebPluginPageProps<PluginDetail>) {
	const { i18n, t } = useLingui()
	const { version } = data
	const title = localized(data.title, i18n.locale) || data.id
	const npmUrl = `https://www.npmjs.com/package/${data.package}`
	const crumbs = [{ label: t`插件市场`, to: '/market' }, { label: title }]
	return (
		<>
			<PaneBar>
				<Crumbs className="min-w-0 flex-1" items={crumbs} />
			</PaneBar>
			<Crumbs className="mb-2 lg:hidden" items={crumbs} />
			<PageHeader title={title} bar={false} actions={<ReportButton id={data.id} />} />
			<div className="flex flex-col gap-5">
				{data.description !== '' && <p className="break-words">{data.description}</p>}
				<p className="text-ink-weak flex flex-wrap items-center gap-2.5 text-meta">
					<span>v{version}</span>
					<Marks entry={data} />
					{data.hasBrowserCode && (
						<Tag>
							<Trans>含前端代码</Trans>
						</Tag>
					)}
					{data.publishedAt !== null && <Timestamp iso={data.publishedAt} />}
				</p>
				{data.advisories.map((advisory) => (
					<AdvisoryNotice
						key={advisory.id}
						advisory={advisory}
						unaffected={advisory.affectsCurrent ? undefined : version}
					/>
				))}
				{data.deprecated !== null && <Notice tone="warning">{data.deprecated}</Notice>}
				<section>
					<SectionLabel>
						<Trans>安装</Trans>
					</SectionLabel>
					<Panel className="flex flex-wrap items-center gap-3 px-4 py-3">
						<code className="text-ink-strong font-mono break-all select-all">{data.package}</code>
						<CopyButton text={data.package} tone="primary" size="md">
							<Trans>复制包名</Trans>
						</CopyButton>
					</Panel>
				</section>
				<section>
					<SectionLabel>
						<Trans>能力声明</Trans>
					</SectionLabel>
					<Capabilities declared={data.capabilities} />
				</section>
				<section>
					<SectionLabel>
						<Trans>来源</Trans>
					</SectionLabel>
					<Panel as="ul" className="flex flex-col gap-1 px-4 py-3 text-meta">
						<li className="break-all">
							<a
								href={data.repositoryUrl}
								target="_blank"
								rel="noreferrer nofollow"
								className="underline"
							>
								{data.repositoryUrl}
							</a>
						</li>
						<li>
							<a href={npmUrl} target="_blank" rel="noreferrer nofollow" className="underline">
								<Trans>npm 页面</Trans>
							</a>
						</li>
						<li className="text-ink-weak">{formatBytes(data.totalBytes, i18n.locale)}</li>
						{data.engine !== null && (
							<li className="text-ink-weak">
								<Trans>
									插件 API <span className="font-mono">{data.engine}</span>
								</Trans>
							</li>
						)}
					</Panel>
				</section>
				<section>
					<SectionLabel>
						<Trans>版本</Trans>
					</SectionLabel>
					<Panel as="ul" className="divide-line-soft divide-y">
						{data.versions.map((entry) => (
							<li key={entry.version} className="flex flex-wrap items-center gap-2 px-4 py-2">
								<span className="text-ink-strong">v{entry.version}</span>
								{entry.reviewed && (
									<Tag tone="success">
										<Trans>已审核</Trans>
									</Tag>
								)}
								{entry.advisory !== null && (
									<Tag tone={LEVELS[entry.advisory].tone}>
										{i18n._(LEVELS[entry.advisory].label)}
									</Tag>
								)}
								{entry.publishedAt !== null && (
									<Timestamp
										iso={entry.publishedAt}
										className="text-ink-faint ml-auto text-micro"
									/>
								)}
							</li>
						))}
					</Panel>
				</section>
			</div>
		</>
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

import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import {
	defineWebPluginPage,
	SidePanes,
	type WebPluginPageLoaderArgs,
	type WebPluginPageProps,
} from '@pluxum/sdk/web'
import {
	Button,
	ButtonLink,
	EmptyState,
	PageHeader,
	Pager,
	Panel,
	StageLink,
	Tag,
	Timestamp,
	useStageNavigate,
} from '@pluxum/ui'
import { Blocks, Plus, ShieldCheck } from 'lucide-react'

import type { Catalog, CatalogEntry, PluginDetail, PluginReadme } from '../contract.ts'
import { EXT_ID } from '../shared.ts'
import { CopyPackageIcon } from './copy.tsx'
import { LEVELS, localized, Marks } from './labels.tsx'
import { PluginPane, type CatalogContext, type PluginPageData } from './plugin-pane.tsx'

type CatalogData = Catalog & Readonly<{ q: string; page: number }>

export const catalogPage = defineWebPluginPage<CatalogData, PluginPageData, CatalogContext>({
	path: '/market',
	nav: true,
	aside: true,
	loader: async ({ api, url, page }: WebPluginPageLoaderArgs) => {
		const q = (url.searchParams.get('q') ?? '').slice(0, 100)
		const query = new URLSearchParams({ q, page: String(page) })
		const found = api.orThrow(await api.call<Catalog>(`/ext/${EXT_ID}/search?${query}`))
		return { title: msg`插件市场`, data: { ...found, q, page } }
	},
	component: CatalogPage,
	detail: {
		path: 'p/:id',
		loader: async ({ api, params, i18n }) => {
			const id = encodeURIComponent(params.id ?? '')
			const [detail, readme] = await Promise.all([
				api.call<PluginDetail>(`/ext/${EXT_ID}/plugin?id=${id}`),
				api.call<PluginReadme>(`/ext/${EXT_ID}/readme?id=${id}`),
			])
			const plugin = api.orThrow(detail)
			return {
				title: localized(plugin.title, i18n.locale) || plugin.id,
				description: plugin.description,
				// The page is worth having without its README.
				data: { ...plugin, readme: readme.ok ? readme.value : null },
			}
		},
		component: PluginPane,
	},
})

/** A page of the catalogue, or a plugin of it with that page beside it. */
function marketHref(q: string, page = 1, id?: string): string {
	const query = new URLSearchParams()
	if (q !== '') query.set('q', q)
	if (page > 1) query.set('page', String(page))
	const path = id === undefined ? '/market' : `/market/p/${encodeURIComponent(id)}`
	return query.size > 0 ? `${path}?${query}` : path
}

function CatalogPage({
	data,
	params,
	renderDetail,
}: WebPluginPageProps<CatalogData, CatalogContext>) {
	const { t } = useLingui()
	const { q, page, items } = data
	const openId = renderDetail === null ? undefined : params.id
	const pager = <Pager page={page} pageSize={data.pageSize} total={data.total} />
	if (renderDetail !== null) {
		return (
			<SidePanes
				label={t`插件列表`}
				open
				full
				aside={
					<>
						<PageHeader
							title={
								<StageLink to={marketHref(q, page)} className="hover:text-accent">
									<Trans>插件市场</Trans>
								</StageLink>
							}
						/>
						<SearchForm q={q} openId={openId} />
						{items.length === 0 ? (
							<p className="text-ink-weak py-8 text-center text-ui">
								{q === '' ? <Trans>还没有插件</Trans> : <Trans>没有找到插件</Trans>}
							</p>
						) : (
							<ul className="-mx-2 space-y-0.5">
								{items.map((entry) => (
									<SideRow
										key={entry.id}
										entry={entry}
										href={marketHref(q, page, entry.id)}
										active={entry.id === openId}
									/>
								))}
							</ul>
						)}
						{pager}
					</>
				}
			>
				{renderDetail({ closeHref: marketHref(q, page) })}
			</SidePanes>
		)
	}
	return (
		<SidePanes label={t`插件列表`} open aside={null}>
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
			<SearchForm q={q} />
			{items.length === 0 ? (
				<EmptyState icon={Blocks} title={q === '' ? t`还没有插件` : t`没有找到插件`} />
			) : (
				<Panel as="ul" className="divide-line-soft divide-y">
					{items.map((entry) => (
						<CatalogRow key={entry.id} entry={entry} href={marketHref(q, page, entry.id)} />
					))}
				</Panel>
			)}
			{pager}
		</SidePanes>
	)
}

/** Searches the catalogue; beside an open plugin (`openId`) that one stays open. */
function SearchForm({ q, openId }: { q: string; openId?: string }) {
	const { t } = useLingui()
	const navigate = useStageNavigate()
	const beside = openId !== undefined
	return (
		<form
			role="search"
			className={`flex gap-2 ${beside ? 'mb-3' : 'mb-4'}`}
			onSubmit={(event) => {
				event.preventDefault()
				const value = new FormData(event.currentTarget).get('q')
				void navigate(marketHref(typeof value === 'string' ? value.trim() : '', 1, openId))
			}}
		>
			<input
				key={q}
				type="search"
				name="q"
				defaultValue={q}
				maxLength={100}
				aria-label={t`搜索插件`}
				placeholder={t`搜索插件`}
				className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 border outline-none"
			/>
			{!beside && (
				<Button type="submit" tone="primary">
					<Trans>搜索</Trans>
				</Button>
			)}
			{q !== '' && (
				<ButtonLink to={marketHref('', 1, openId)} tone="ghost">
					<Trans>清除</Trans>
				</ButtonLink>
			)}
		</form>
	)
}

/** A plugin in the column beside an open one: two lines, its warnings kept. */
function SideRow({ entry, href, active }: { entry: CatalogEntry; href: string; active: boolean }) {
	const { i18n } = useLingui()
	const { advisory } = entry
	return (
		<li>
			<StageLink
				to={href}
				prefetch="intent"
				aria-current={active ? 'page' : undefined}
				className={`block rounded-[2px] px-2 py-2 ${active ? 'bg-selected' : 'hover:bg-hover active:bg-pressed'}`}
			>
				<span className="flex items-center gap-1.5">
					<span className="text-ink-strong min-w-0 truncate text-ui font-bold">
						{localized(entry.title, i18n.locale) || entry.id}
					</span>
					<span className="text-ink-weak shrink-0 text-meta">v{entry.version}</span>
					{advisory !== null && (
						<Tag tone={LEVELS[advisory].tone}>{i18n._(LEVELS[advisory].label)}</Tag>
					)}
				</span>
				<span className="text-ink-weak mt-0.5 block truncate text-meta">
					{entry.description || entry.package}
				</span>
			</StageLink>
		</li>
	)
}

function CatalogRow({ entry, href }: { entry: CatalogEntry; href: string }) {
	const { i18n } = useLingui()
	return (
		<li className="hover:bg-hover relative px-4 py-3 transition-colors">
			<div className="flex flex-wrap items-center gap-2">
				{/* The link's box covers the row, so the whole row is clickable. */}
				<StageLink to={href} className="text-ink-strong font-bold after:absolute after:inset-0">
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

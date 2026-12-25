import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MarketEntry } from '@pluxum/runtime'
import {
	Button,
	ButtonAnchor,
	ButtonLink,
	EmptyState,
	Notice,
	PageHeader,
	Pager,
	Panel,
	Tag,
	Timestamp,
	useStageNavigate,
} from '@pluxum/ui'
import { Blocks, Plus } from 'lucide-react'
import { Outlet, useParams, useRevalidator } from 'react-router'

import type { Route } from './+types/market'
import { MarketMarks } from '../components/admin/market-parts'
import { CopyPackageIcon, REGISTRY_REPO_URL } from '../components/market/public-market-parts'
import { SidePanes, StageLink } from '../components/stage/stage'
import { i18nOfRoot } from '../lib/i18n'
import { requirePublicMarket, searchMarket } from '../lib/market.server'
import { localizedTitle } from '../lib/plugin-install'
import { ADVISORY_LEVELS, type PluginAdvisoryLevel } from '../lib/plugin-safety'
import { pageTitle } from '../lib/site'
import { defineStage } from '../lib/stage'

export const handle = defineStage({ layer: 'page', nav: true, aside: true })

export interface PublicMarketOutletContext {
	readonly closeHref: string
}

const TITLE = msg`模块目录`

export function meta({ matches }: Route.MetaArgs): Route.MetaDescriptors {
	const root = matches[0].loaderData
	return [{ title: pageTitle(root, i18nOfRoot(root)._(TITLE)) }]
}

export async function loader({ request }: Route.LoaderArgs) {
	const origin = requirePublicMarket()
	const url = new URL(request.url)
	const q = (url.searchParams.get('q') ?? '').slice(0, 100)
	const page = Math.max(1, Math.trunc(Number(url.searchParams.get('page'))) || 1)
	try {
		const found = await searchMarket(origin, { q, page })
		return { q, page, catalog: found, unavailable: false }
	} catch {
		return { q, page, catalog: null, unavailable: true }
	}
}

/** A page of the public catalogue, or a plugin of it with that page beside it. */
function marketHref(q: string, page = 1, id?: string): string {
	const query = new URLSearchParams()
	if (q !== '') query.set('q', q)
	if (page > 1) query.set('page', String(page))
	const path = id === undefined ? '/market' : `/market/p/${encodeURIComponent(id)}`
	return query.size > 0 ? `${path}?${query}` : path
}

export default function PublicMarketRoute({ loaderData }: Route.ComponentProps) {
	const { t } = useLingui()
	const params = useParams()
	const revalidator = useRevalidator()
	const { q, page, catalog, unavailable } = loaderData
	const items = catalog?.items ?? []
	const openId = params.id
	const pager =
		catalog === null ? null : (
			<Pager page={page} pageSize={catalog.pageSize} total={catalog.total} />
		)

	const unreachable = (
		<Notice tone="warning">
			<p>
				<Trans>无法连接模块目录</Trans>
			</p>
			<Button
				type="button"
				size="sm"
				className="mt-2"
				isPending={revalidator.state === 'loading'}
				onPress={() => void revalidator.revalidate()}
			>
				<Trans>重试</Trans>
			</Button>
		</Notice>
	)

	if (openId !== undefined) {
		return (
			<SidePanes
				label={t`模块列表`}
				open
				full
				aside={
					<>
						<PageHeader
							title={
								<StageLink to={marketHref(q, page)} className="hover:text-accent">
									<Trans>模块目录</Trans>
								</StageLink>
							}
						/>
						<SearchForm q={q} openId={openId} />
						{unavailable ? (
							unreachable
						) : items.length === 0 ? (
							<p className="text-ink-weak py-8 text-center text-ui">
								{q === '' ? <Trans>还没有模块</Trans> : <Trans>没有找到模块</Trans>}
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
				<Outlet context={{ closeHref: marketHref(q, page) } satisfies PublicMarketOutletContext} />
			</SidePanes>
		)
	}

	return (
		<SidePanes label={t`模块列表`} open aside={null}>
			<PageHeader
				title={t`模块目录`}
				actions={
					<ButtonAnchor
						href={REGISTRY_REPO_URL}
						target="_blank"
						rel="noreferrer"
						tone="secondary"
						size="sm"
					>
						<Plus aria-hidden size={14} />
						<Trans>提交模块</Trans>
					</ButtonAnchor>
				}
			/>
			<SearchForm q={q} />
			{unavailable ? (
				unreachable
			) : items.length === 0 ? (
				<EmptyState icon={Blocks} title={q === '' ? t`还没有模块` : t`没有找到模块`} />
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
				aria-label={t`搜索模块`}
				placeholder={t`搜索模块`}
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

const isAdvisoryLevel = (level: string): level is PluginAdvisoryLevel =>
	Object.hasOwn(ADVISORY_LEVELS, level)

/** A plugin in the column beside an open one: two lines, its warnings kept. */
function SideRow({ entry, href, active }: { entry: MarketEntry; href: string; active: boolean }) {
	const { i18n } = useLingui()
	const { advisory } = entry
	const level = advisory !== null && isAdvisoryLevel(advisory) ? ADVISORY_LEVELS[advisory] : null
	return (
		<li>
			<StageLink
				to={href}
				prefetch="intent"
				aria-current={active ? 'page' : undefined}
				className={`block rounded-[2px] px-2 py-2 ${
					active ? 'bg-selected' : 'hover:bg-hover active:bg-pressed'
				}`}
			>
				<span className="flex items-center gap-1.5">
					<span className="text-ink-strong min-w-0 truncate text-ui font-bold">
						{localizedTitle(entry.title, i18n.locale) ?? entry.id}
					</span>
					<span className="text-ink-weak shrink-0 text-meta">v{entry.version}</span>
					{level !== null && <Tag tone={level.tone}>{i18n._(level.label)}</Tag>}
				</span>
				<span className="text-ink-weak mt-0.5 block truncate text-meta">
					{entry.description || entry.package}
				</span>
			</StageLink>
		</li>
	)
}

function CatalogRow({ entry, href }: { entry: MarketEntry; href: string }) {
	const { i18n } = useLingui()
	return (
		<li className="hover:bg-hover relative px-4 py-3 transition-colors">
			<div className="flex flex-wrap items-center gap-2">
				<StageLink to={href} className="text-ink-strong font-bold after:absolute after:inset-0">
					{localizedTitle(entry.title, i18n.locale) ?? entry.id}
				</StageLink>
				<span className="text-ink-weak text-meta">v{entry.version}</span>
				<MarketMarks entry={entry} />
				{entry.publishedAt !== null && (
					<Timestamp iso={entry.publishedAt} className="text-ink-faint ml-auto text-micro" />
				)}
			</div>
			{entry.description !== '' && (
				<p className="text-ink mt-0.5 break-words">{entry.description}</p>
			)}
			<div className="flex items-center gap-1">
				<span className="text-ink-weak relative z-10 font-mono text-micro break-all select-all">
					{entry.package}
				</span>
				<CopyPackageIcon name={entry.package} />
			</div>
		</li>
	)
}

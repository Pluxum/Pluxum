import { Trans, useLingui } from '@lingui/react/macro'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import {
	Button,
	ButtonLink,
	getForumJson,
	MetaList,
	Notice,
	Pager,
	PaneBar,
	Panel,
	SegmentNav,
	StageLink,
	Tag,
	useStageNavigate,
} from '@pluxum/ui'

import type { MarketEntry, MarketPage } from '../../lib/market'
import { localizedTitle } from '../../lib/plugin-install'
import { InstallAction, InstallFailureNotice, MarketMarks } from './market-parts'
import {
	INSTALL_PAGE,
	marketHref,
	usePluginReview,
	type PluginReviewStarter,
} from './use-plugin-review'

type Show = 'all' | 'upgradable' | 'installed'

const SHOWN: Readonly<Record<Show, (entry: MarketEntry) => boolean>> = {
	all: () => true,
	upgradable: ({ upgrade }) => upgrade,
	installed: ({ installedVersion }) => installedVersion !== null,
}

/** The page of the market the address asks for (`?q=`, `?page=`), so coming back finds it again. */
export function useMarketPage() {
	const [params] = useSearchParams()
	const q = (params.get('q') ?? '').slice(0, 100)
	const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1)
	const found = useQuery({
		queryKey: ['admin-plugin-market', q, page],
		queryFn: ({ signal }) =>
			getForumJson<MarketPage>(
				`/admin/plugin-market?${new URLSearchParams({ q, page: String(page) })}`,
				signal,
			),
		placeholderData: keepPreviousData,
		retry: false,
	})
	return { q, page, found }
}

/** Searches the market; beside an open plugin (`openId`) that one stays open. */
function MarketSearch({
	q,
	openId,
	className,
	children,
}: {
	q: string
	openId?: string
	className: string
	children?: ReactNode
}) {
	const { t } = useLingui()
	const navigate = useStageNavigate()
	return (
		<form
			role="search"
			className={className}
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
				className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 basis-48 border outline-none"
			/>
			{children}
			{q !== '' && (
				<ButtonLink to={marketHref('', 1, openId)} tone="ghost">
					<Trans>清除</Trans>
				</ButtonLink>
			)}
		</form>
	)
}

function MarketUnreachable({ found }: { found: ReturnType<typeof useMarketPage>['found'] }) {
	return (
		<Notice tone="warning">
			<p>
				<Trans>无法连接模块目录</Trans>
			</p>
			<Button
				type="button"
				size="sm"
				className="mt-2"
				isPending={found.isFetching}
				onPress={() => void found.refetch()}
			>
				<Trans>重试</Trans>
			</Button>
		</Notice>
	)
}

/** The market as the column beside one of its plugins. */
export function MarketColumn({ openId }: { openId: string }) {
	const { i18n } = useLingui()
	const { q, page, found } = useMarketPage()
	const { data } = found
	return (
		<>
			<PaneBar>
				<h2 className="text-ink-strong min-w-0 flex-1 truncate text-heading font-bold">
					<StageLink to={marketHref(q, page)} className="hover:text-accent">
						<Trans>模块目录</Trans>
					</StageLink>
				</h2>
			</PaneBar>
			<MarketSearch q={q} openId={openId} className="mb-3 flex gap-2" />
			{found.isError ? (
				<MarketUnreachable found={found} />
			) : data === undefined ? (
				<p role="status" className="text-ink-weak">
					<Trans>正在读取模块目录…</Trans>
				</p>
			) : (
				<>
					{data.items.length === 0 && (
						<p role="status" className="text-ink-weak py-8 text-center text-ui">
							<Trans>没有找到模块</Trans>
						</p>
					)}
					<ul className="-mx-2 space-y-0.5">
						{data.items.map((entry) => (
							<li key={entry.package}>
								<StageLink
									to={marketHref(q, page, entry.id)}
									prefetch="intent"
									aria-current={entry.id === openId ? 'page' : undefined}
									className={`block rounded-[2px] px-2 py-2 ${
										entry.id === openId ? 'bg-selected' : 'hover:bg-hover active:bg-pressed'
									}`}
								>
									<span className="flex items-center gap-1.5">
										<span className="text-ink-strong min-w-0 truncate text-ui font-bold">
											{localizedTitle(entry.title, i18n.locale) ?? entry.id}
										</span>
										<span className="text-ink-weak shrink-0 text-meta">v{entry.version}</span>
										{entry.upgrade ? (
											<Tag tone="accent">
												<Trans>可升级</Trans>
											</Tag>
										) : (
											entry.installedVersion !== null && (
												<Tag>
													<Trans>已安装</Trans>
												</Tag>
											)
										)}
									</span>
									<span className="text-ink-weak mt-0.5 block truncate text-meta">
										{entry.description || entry.package}
									</span>
								</StageLink>
							</li>
						))}
					</ul>
					<Pager page={page} pageSize={data.pageSize} total={data.total} />
				</>
			)}
		</>
	)
}

/** Browses the market. */
export function MarketBrowser() {
	const { t } = useLingui()
	const { q, page, found } = useMarketPage()
	const review = usePluginReview()
	// Narrows the page on show; the market itself only searches.
	const [show, setShow] = useState<Show>('all')
	const pageKey = `${q}\0${page}`
	const [lastPageKey, setLastPageKey] = useState(pageKey)
	if (lastPageKey !== pageKey) {
		setLastPageKey(pageKey)
		setShow('all')
	}
	const { data } = found
	const items = data?.items ?? []
	const shown = items.filter(SHOWN[show])
	const upgradable = items.filter(SHOWN.upgradable).length
	const filters: ReadonlyArray<readonly [Show, string]> = [
		['all', t`全部`],
		['upgradable', upgradable > 0 ? t`可升级（${upgradable}）` : t`可升级`],
		['installed', t`已安装`],
	]

	return (
		<div className="flex flex-col gap-4">
			<MarketSearch q={q} className="flex flex-wrap gap-2">
				<Button type="submit" isPending={found.isFetching && !found.isError}>
					<Trans>搜索</Trans>
				</Button>
				<ButtonLink to={INSTALL_PAGE}>
					<Trans>按包名安装</Trans>
				</ButtonLink>
			</MarketSearch>
			{found.isError ? (
				<MarketUnreachable found={found} />
			) : data === undefined ? (
				<p role="status" className="text-ink-weak">
					<Trans>正在读取模块目录…</Trans>
				</p>
			) : data.items.length === 0 ? (
				<p role="status" className="text-ink-weak">
					{q === '' ? (
						<Trans>目录里还没有模块</Trans>
					) : (
						<>
							<Trans>没有找到模块</Trans>{' '}
							<StageLink to="/admin/market" className="underline">
								<Trans>清除搜索</Trans>
							</StageLink>
						</>
					)}
				</p>
			) : (
				<>
					<SegmentNav
						tabs
						label={t`按状态筛选`}
						name="market-filter"
						items={filters.map(([value, content]) => ({
							id: value,
							active: show === value,
							onSelect: () => setShow(value),
							content,
						}))}
					/>
					{shown.length === 0 ? (
						<p role="status" className="text-ink-weak">
							<Trans>本页没有符合条件的模块</Trans>
						</p>
					) : (
						<Panel as="ul" className="divide-line-soft border-line-soft divide-y border">
							{shown.map((entry) => (
								<MarketRow
									key={entry.package}
									entry={entry}
									href={marketHref(q, page, entry.id)}
									review={review}
								/>
							))}
						</Panel>
					)}
					<Pager page={page} pageSize={data.pageSize} total={data.total} />
				</>
			)}
		</div>
	)
}

function MarketRow({
	entry,
	href,
	review,
}: {
	entry: MarketEntry
	href: string
	review: PluginReviewStarter
}) {
	const { i18n } = useLingui()
	const { installedVersion } = entry
	return (
		<li className="hover:bg-hover relative flex flex-wrap items-center gap-3 px-5 py-3 transition-colors">
			<div className="min-w-0 flex-1 basis-64">
				<p className="flex flex-wrap items-center gap-2">
					{/* The link's box covers the row, so the whole row is clickable. */}
					<StageLink to={href} className="text-ink-strong font-bold after:absolute after:inset-0">
						{localizedTitle(entry.title, i18n.locale) ?? entry.id}
					</StageLink>
					<span className="text-ink-weak text-meta">v{entry.version}</span>
					<MarketMarks entry={entry} />
				</p>
				{entry.description !== '' && <p className="text-meta break-words">{entry.description}</p>}
				<MetaList className="text-ink-weak flex-wrap text-micro">
					<li className="min-w-0 font-mono break-all">{entry.package}</li>
					{installedVersion !== null && (
						<li>
							<Trans>已安装 v{installedVersion}</Trans>
						</li>
					)}
				</MetaList>
			</div>
			<InstallAction entry={entry} review={review} />
			<InstallFailureNotice name={entry.package} review={review} />
		</li>
	)
}

import { Trans, useLingui } from '@lingui/react/macro'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import {
	Button,
	ButtonLink,
	getForumJson,
	Notice,
	Pager,
	Panel,
	StageLink,
	useStageNavigate,
} from '@pluxum/ui'

import type { MarketEntry, MarketPage } from '../../lib/market'
import { localizedTitle } from '../../lib/plugin-install'
import { InstallAction, InstallFailureNotice, MarketMarks } from './market-parts'
import {
	INSTALL_PAGE,
	marketPluginPage,
	usePluginReview,
	type PluginReviewStarter,
} from './use-plugin-review'

type Show = 'all' | 'upgradable' | 'installed'

const SHOWN: Readonly<Record<Show, (entry: MarketEntry) => boolean>> = {
	all: () => true,
	upgradable: ({ upgrade }) => upgrade,
	installed: ({ installedVersion }) => installedVersion !== null,
}

/** Browses the market. The search and page are in the address, so coming back finds them again. */
export function MarketBrowser() {
	const { t } = useLingui()
	const navigate = useStageNavigate()
	const [params] = useSearchParams()
	const q = (params.get('q') ?? '').slice(0, 100)
	const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1)
	const review = usePluginReview()
	// Narrows the page on show; the market itself only searches.
	const [show, setShow] = useState<Show>('all')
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
			<form
				role="search"
				className="flex flex-wrap gap-2"
				onSubmit={(event) => {
					event.preventDefault()
					const value = new FormData(event.currentTarget).get('q')
					const next = typeof value === 'string' ? value.trim() : ''
					void navigate(
						next === '' ? '/admin/market' : `/admin/market?q=${encodeURIComponent(next)}`,
					)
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
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 basis-48 border outline-none"
				/>
				<Button type="submit" isPending={found.isFetching && !found.isError}>
					<Trans>搜索</Trans>
				</Button>
				{q !== '' && (
					<ButtonLink to="/admin/market" tone="ghost">
						<Trans>清除</Trans>
					</ButtonLink>
				)}
				<ButtonLink to={INSTALL_PAGE}>
					<Trans>按包名安装</Trans>
				</ButtonLink>
			</form>
			{found.isError ? (
				<Notice tone="warning">
					<p>
						<Trans>无法连接插件市场</Trans>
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
			) : data === undefined ? (
				<p role="status" className="text-ink-weak">
					<Trans>正在读取插件市场…</Trans>
				</p>
			) : data.items.length === 0 ? (
				<p role="status" className="text-ink-weak">
					{q === '' ? (
						<Trans>市场里还没有插件</Trans>
					) : (
						<>
							<Trans>没有找到插件</Trans>{' '}
							<StageLink to="/admin/market" className="underline">
								<Trans>清除搜索</Trans>
							</StageLink>
						</>
					)}
				</p>
			) : (
				<>
					<div role="group" aria-label={t`按状态筛选`} className="flex flex-wrap gap-1">
						{filters.map(([value, label]) => (
							<button
								key={value}
								type="button"
								aria-pressed={show === value}
								onClick={() => setShow(value)}
								className={`flex h-control cursor-pointer items-center rounded-[2px] border px-3 text-meta whitespace-nowrap ${
									show === value
										? 'border-accent bg-selected text-ink-strong font-bold'
										: 'border-line bg-page text-ink-weak hover:border-ink-weak hover:text-ink-strong'
								}`}
							>
								{label}
							</button>
						))}
					</div>
					{shown.length === 0 ? (
						<p role="status" className="text-ink-weak">
							<Trans>本页没有符合条件的插件</Trans>
						</p>
					) : (
						<Panel as="ul" className="divide-line-soft border-line-soft divide-y border">
							{shown.map((entry) => (
								<MarketRow key={entry.package} entry={entry} review={review} />
							))}
						</Panel>
					)}
					<Pager page={page} pageSize={data.pageSize} total={data.total} />
				</>
			)}
		</div>
	)
}

function MarketRow({ entry, review }: { entry: MarketEntry; review: PluginReviewStarter }) {
	const { i18n } = useLingui()
	const { installedVersion } = entry
	return (
		<li className="hover:bg-hover relative flex flex-wrap items-center gap-3 px-5 py-3 transition-colors">
			<div className="min-w-0 flex-1 basis-64">
				<p className="flex flex-wrap items-center gap-2">
					{/* The link's box covers the row, so the whole row is clickable. */}
					<StageLink
						to={marketPluginPage(entry.id)}
						className="text-ink-strong font-bold after:absolute after:inset-0"
					>
						{localizedTitle(entry.title, i18n.locale) ?? entry.id}
					</StageLink>
					<span className="text-ink-weak text-meta">v{entry.version}</span>
					<MarketMarks entry={entry} />
				</p>
				{entry.description !== '' && <p className="text-meta break-words">{entry.description}</p>}
				<p className="text-ink-weak text-micro">
					<span className="font-mono break-all">{entry.package}</span>
					{installedVersion !== null && (
						<>
							{' · '}
							<Trans>已安装 v{installedVersion}</Trans>
						</>
					)}
				</p>
			</div>
			<InstallAction entry={entry} review={review} />
			<InstallFailureNotice name={entry.package} review={review} />
		</li>
	)
}

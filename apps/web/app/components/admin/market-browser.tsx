import { Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Button, getForumJson, Notice, Panel, StageLink, Tag } from '@pluxum/ui'

import { localizedTitle } from '../../lib/plugin-install'

export interface MarketEntry {
	readonly id: string
	readonly package: string
	readonly title: Readonly<Record<string, string>>
	readonly description: string
	readonly version: string
	readonly reviewed: boolean
	readonly deprecated: string | null
	readonly advisory: string | null
	/** Works with this Pluxum. */
	readonly compatible: boolean
	readonly installedVersion: string | null
}

interface MarketPage {
	readonly items: readonly MarketEntry[]
	readonly total: number
	readonly pageSize: number
}

/** Browses the market. A row opens the plugin's page; picking one starts its install. */
export function MarketBrowser({
	marketOrigin,
	busy,
	onPick,
}: {
	/** Where the market's pages are; '' when this forum runs the market itself. */
	marketOrigin: string
	busy: boolean
	onPick: (packageName: string) => void
}) {
	const { t, i18n } = useLingui()
	const [draft, setDraft] = useState('')
	const [query, setQuery] = useState({ q: '', page: 1 })
	const found = useQuery({
		queryKey: ['admin-plugin-market', query],
		queryFn: ({ signal }) =>
			getForumJson<MarketPage>(
				`/admin/plugin-market?${new URLSearchParams({ q: query.q, page: String(query.page) })}`,
				signal,
			),
		retry: false,
	})
	const { data } = found
	const pages = data ? Math.ceil(data.total / data.pageSize) : 0

	return (
		<Panel className="border-line-soft flex flex-col gap-3 border px-5 py-4">
			<form
				role="search"
				className="flex gap-2"
				onSubmit={(event) => {
					event.preventDefault()
					setQuery({ q: draft.trim(), page: 1 })
				}}
			>
				<input
					type="search"
					value={draft}
					onChange={(event) => setDraft(event.currentTarget.value)}
					maxLength={100}
					aria-label={t`搜索市场里的插件`}
					placeholder={t`搜索市场里的插件`}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 border outline-none"
				/>
				<Button type="submit" isPending={found.isFetching}>
					<Trans>搜索</Trans>
				</Button>
			</form>
			{found.isError && (
				<Notice tone="warning">
					<Trans>暂时连不上插件市场。仍可以在“插件 › 安装”里按包名安装。</Trans>
				</Notice>
			)}
			{data?.items.length === 0 && (
				<p className="text-ink-weak">
					<Trans>没有找到插件</Trans>
				</p>
			)}
			{data !== undefined && data.items.length > 0 && (
				<ul className="divide-line-soft divide-y">
					{data.items.map((entry) => (
						<li
							key={entry.package}
							className="hover:bg-hover relative -mx-5 flex flex-wrap items-center gap-3 px-5 py-3 transition-colors"
						>
							<div className="min-w-0 flex-1 basis-64">
								<p className="flex flex-wrap items-center gap-2">
									<PluginLink origin={marketOrigin} id={entry.id}>
										{localizedTitle(entry.title, i18n.locale) ?? entry.id}
									</PluginLink>
									<span className="text-ink-weak text-meta">v{entry.version}</span>
									{entry.reviewed && (
										<Tag tone="success">
											<Trans>市场已审核</Trans>
										</Tag>
									)}
									{entry.advisory !== null && (
										<Tag tone="warning">
											<Trans>有召回提示</Trans>
										</Tag>
									)}
									{entry.deprecated !== null && (
										<Tag tone="warning">
											<Trans>作者已弃用</Trans>
										</Tag>
									)}
								</p>
								{entry.description !== '' && (
									<p className="text-meta break-words">{entry.description}</p>
								)}
								<p className="text-ink-weak font-mono text-micro break-all">{entry.package}</p>
							</div>
							{entry.installedVersion === entry.version ? (
								<span className="text-ink-weak text-meta">
									<Trans>已安装</Trans>
								</span>
							) : entry.compatible ? (
								<Button
									type="button"
									size="sm"
									className="relative z-10"
									isDisabled={busy}
									onPress={() => onPick(entry.package)}
								>
									<Trans>下载并审阅</Trans>
								</Button>
							) : (
								<span className="text-ink-weak text-meta">
									<Trans>需要其他版本的 Pluxum</Trans>
								</span>
							)}
						</li>
					))}
				</ul>
			)}
			{pages > 1 && (
				<div className="flex items-center justify-end gap-2 text-meta">
					<Button
						type="button"
						size="sm"
						tone="ghost"
						isDisabled={query.page <= 1}
						onPress={() => setQuery(({ q, page }) => ({ q, page: page - 1 }))}
					>
						<Trans>上一页</Trans>
					</Button>
					<span className="text-ink-weak tabular-nums">
						{query.page} / {pages}
					</span>
					<Button
						type="button"
						size="sm"
						tone="ghost"
						isDisabled={query.page >= pages}
						onPress={() => setQuery(({ q, page }) => ({ q, page: page + 1 }))}
					>
						<Trans>下一页</Trans>
					</Button>
				</div>
			)}
		</Panel>
	)
}

/** The link's box covers the row, so the whole row is clickable. Another site opens beside this one. */
function PluginLink({ origin, id, children }: { origin: string; id: string; children: ReactNode }) {
	const path = `/market/p/${encodeURIComponent(id)}`
	const className = 'text-ink-strong font-bold after:absolute after:inset-0'
	return origin === '' ? (
		<StageLink to={path} className={className}>
			{children}
		</StageLink>
	) : (
		<a href={new URL(path, origin).href} target="_blank" rel="noreferrer" className={className}>
			{children}
		</a>
	)
}

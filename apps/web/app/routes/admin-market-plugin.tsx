import { Trans, useLingui } from '@lingui/react/macro'
import { ChevronRight, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { data, redirect, useRevalidator } from 'react-router'
import {
	Button,
	ButtonLink,
	Crumbs,
	Notice,
	PaneBar,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
} from '@pluxum/ui'

import type { Route } from './+types/admin-market-plugin'
import { MarketColumn, useMarketPage } from '../components/admin/market-browser'
import { InstallAction, InstallFailureNotice, MarketMarks } from '../components/admin/market-parts'
import { Capabilities, Fact } from '../components/admin/plugin-facts'
import { Advisories } from '../components/admin/plugin-safety'
import { marketHref, usePluginReview } from '../components/admin/use-plugin-review'
import { usePaneScroll, useSmoothScroll } from '../components/stage/smooth-scroll'
import { NestedPanes } from '../components/stage/stage'
import { fetchAdminRuntimeJson } from '../lib/admin-p4'
import type { MarketPlugin } from '../lib/market'
import { marketEdition, requireClientMarket } from '../lib/market.server'
import { formatBytes, localizedTitle } from '../lib/plugin-install'
import { defineStage } from '../lib/stage'

/** The market is a column of its own beside the admin sections, as the plugins are. */
export const handle = defineStage({
	layer: 'page',
	nav: true,
	wide: true,
	aside: true,
	nested: true,
	detail: true,
})

/** One plugin of the market, installable on this site with one press. */
export async function loader({ request, params }: Route.LoaderArgs) {
	const id = encodeURIComponent(params.id)
	if (marketEdition() === 'official') throw redirect(`/market/p/${id}`)
	const marketUrl = requireClientMarket()
	const result = await fetchAdminRuntimeJson<MarketPlugin>(request, `/admin/plugin-market/${id}`)
	if (!result.ok && !result.available) throw data(null, { status: 404 })
	return {
		id: params.id,
		plugin: result.ok ? result.value : null,
		publicPage: new URL(`/market/p/${id}`, marketUrl).href,
	}
}

export default function AdminMarketPluginRoute({ loaderData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const { id, plugin, publicPage } = loaderData
	const { q, page } = useMarketPage()
	const revalidator = useRevalidator()
	const listRef = useRef<HTMLElement>(null)
	const mainRef = useRef<HTMLDivElement>(null)
	useSmoothScroll(listRef)
	useSmoothScroll(mainRef)
	usePaneScroll(mainRef, id)
	const title = localizedTitle(plugin?.title, i18n.locale) ?? id
	const closeHref = marketHref(q, page)
	return (
		<NestedPanes
			label={t`插件市场`}
			open
			asideRef={listRef}
			mainRef={mainRef}
			aside={<MarketColumn openId={id} />}
		>
			<PaneBar>
				<p className="text-ink-strong min-w-0 flex-1 truncate text-heading font-bold">{title}</p>
				<ButtonLink
					to={closeHref}
					tone="ghost"
					aria-label={t`关闭`}
					title={t`关闭`}
					className="button--icon-only"
				>
					<X aria-hidden />
				</ButtonLink>
			</PaneBar>
			<div className="flex flex-col gap-4">
				<Crumbs
					className="lg:hidden"
					items={[{ label: t`插件市场`, to: closeHref }, { label: title }]}
				/>
				{plugin === null ? (
					<Notice tone="warning">
						<p>
							<Trans>无法连接插件市场</Trans>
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
				) : (
					// Keyed by plugin, so what one said about its install stays with it.
					<MarketPluginView key={id} plugin={plugin} publicPage={publicPage} />
				)}
			</div>
		</NestedPanes>
	)
}

export function MarketPluginView({
	plugin,
	publicPage,
}: {
	plugin: MarketPlugin
	/** The plugin's page on the market's own site. */
	publicPage: string
}) {
	const { i18n } = useLingui()
	const review = usePluginReview()
	// The version list asks on its own, so that what it says stays beside the row that was pressed.
	const rowReview = usePluginReview()
	const [requested, setRequested] = useState<string | null>(null)
	const busy = review.pending !== null || rowReview.pending !== null
	const { version, engine, installedVersion } = plugin
	return (
		<>
			<Panel className="border-line-soft flex flex-col gap-4 border px-5 py-4">
				<div className="flex flex-wrap items-start gap-3">
					<div className="min-w-0 flex-1 basis-64">
						<div className="flex flex-wrap items-center gap-2">
							<h2 className="text-ink-strong text-heading font-bold">
								{localizedTitle(plugin.title, i18n.locale) ?? plugin.id}
							</h2>
							<span className="text-ink-weak text-meta">v{version}</span>
							<MarketMarks entry={plugin} />
							{plugin.hasBrowserCode && (
								<Tag tone="neutral">
									<Trans>含前端代码</Trans>
								</Tag>
							)}
						</div>
						{plugin.description !== '' && <p className="mt-1 break-words">{plugin.description}</p>}
						{installedVersion !== null && installedVersion !== version && (
							<p className="text-ink-weak mt-1 text-meta">
								<Trans>已安装 v{installedVersion}</Trans>
							</p>
						)}
					</div>
					<InstallAction
						entry={plugin}
						review={review}
						size="md"
						isDisabled={rowReview.pending !== null}
					/>
				</div>
				<InstallFailureNotice name={plugin.package} review={review} />
				{plugin.deprecated !== null && (
					<Notice tone="warning">
						<Trans>作者已弃用这个版本：{plugin.deprecated}</Trans>
					</Notice>
				)}
				<Advisories advisories={plugin.advisories.filter((advisory) => advisory.affectsCurrent)} />
				<Advisories
					advisories={plugin.advisories.filter((advisory) => !advisory.affectsCurrent)}
					unaffected={version}
				/>
				<dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
					<Fact label={<Trans>npm 包</Trans>}>
						<a
							href={`https://www.npmjs.com/package/${plugin.package}/v/${version}`}
							target="_blank"
							rel="noreferrer"
							className="hover:text-accent font-mono underline"
						>
							{plugin.package}
						</a>
					</Fact>
					<Fact label={<Trans>发布者</Trans>}>{plugin.publisher ?? '—'}</Fact>
					<Fact label={<Trans>发布时间</Trans>}>
						{plugin.publishedAt === null ? '—' : <Timestamp iso={plugin.publishedAt} />}
					</Fact>
					<Fact label={<Trans>体积</Trans>}>{formatBytes(plugin.totalBytes, i18n.locale)}</Fact>
					<Fact label={<Trans>源代码</Trans>}>
						{plugin.repositoryUrl === null ? (
							'—'
						) : (
							<a
								href={plugin.repositoryUrl}
								target="_blank"
								rel="noreferrer"
								className="hover:text-accent break-all underline"
							>
								{plugin.repositoryUrl.replace(/^https?:\/\//, '')}
							</a>
						)}
					</Fact>
					<Fact label={<Trans>插件 API</Trans>}>
						<span className="font-mono">{engine ?? '—'}</span>
					</Fact>
					<Fact label={<Trans>市场页面</Trans>}>
						<a
							href={publicPage}
							target="_blank"
							rel="noreferrer"
							className="hover:text-accent underline"
						>
							<Trans>在市场查看</Trans>
						</a>
					</Fact>
				</dl>
			</Panel>

			<Panel className="border-line-soft border px-5 py-4">
				<SectionLabel>
					<Trans>能力声明</Trans>
				</SectionLabel>
				<Capabilities capabilities={plugin.capabilities} />
			</Panel>

			{plugin.readme !== null && plugin.readme !== undefined && plugin.readme.html !== null && (
				<details
					open
					className="group/readme bg-panel border-line-soft self-start rounded-[2px] border"
				>
					<summary className="hover:bg-hover active:bg-pressed flex cursor-pointer list-none items-center gap-2 px-4 py-3 -outline-offset-2 transition-colors [&::-webkit-details-marker]:hidden">
						<ChevronRight
							aria-hidden
							size={14}
							className="text-ink-weak shrink-0 transition-transform group-open/readme:rotate-90"
						/>
						<h3 className="section-label">README</h3>
					</summary>
					<div className="border-line-soft border-t px-4 py-4 sm:px-5">
						<div className="post-body" dangerouslySetInnerHTML={{ __html: plugin.readme.html }} />
						{plugin.readme.truncated && plugin.repositoryUrl !== null && (
							<p className="border-line-soft mt-4 border-t pt-3 text-meta">
								<a
									href={plugin.repositoryUrl}
									target="_blank"
									rel="noreferrer nofollow"
									className="underline"
								>
									<Trans>内容过长，到仓库查看完整 README</Trans>
								</a>
							</p>
						)}
					</div>
				</details>
			)}

			{plugin.versions.length > 0 && (
				<section>
					<SectionLabel>
						<Trans>版本</Trans>
					</SectionLabel>
					<Panel as="ul" className="divide-line-soft border-line-soft divide-y border">
						{plugin.versions.map((entry) => (
							<li key={entry.version} className="flex flex-wrap items-center gap-2 px-4 py-2">
								<span className="text-ink-strong">v{entry.version}</span>
								{entry.version === installedVersion && (
									<Tag tone="accent">
										<Trans>当前版本</Trans>
									</Tag>
								)}
								<MarketMarks entry={entry} />
								<div className="ml-auto flex items-center gap-3">
									{entry.publishedAt !== null && (
										<Timestamp iso={entry.publishedAt} className="text-ink-faint text-micro" />
									)}
									{entry.version !== installedVersion &&
										plugin.compatible &&
										entry.advisory !== 'blocked' &&
										entry.advisory !== 'malicious' && (
											<Button
												type="button"
												size="sm"
												tone="ghost"
												isPending={rowReview.pending !== null && requested === entry.version}
												isDisabled={busy}
												onPress={() => {
													setRequested(entry.version)
													void rowReview.start({
														name: plugin.package,
														version: entry.version,
														marketId: plugin.id,
													})
												}}
											>
												<Trans>安装此版本</Trans>
											</Button>
										)}
								</div>
								{requested === entry.version && (
									<InstallFailureNotice name={plugin.package} review={rowReview} />
								)}
							</li>
						))}
					</Panel>
				</section>
			)}
		</>
	)
}

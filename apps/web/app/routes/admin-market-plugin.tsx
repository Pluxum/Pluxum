import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { data, redirect, useRevalidator } from 'react-router'
import { Button, Crumbs, Notice, Panel, SectionLabel, Tag, Timestamp } from '@pluxum/ui'

import type { Route } from './+types/admin-market-plugin'
import { InstallAction, InstallFailureNotice, MarketMarks } from '../components/admin/market-parts'
import { Capabilities, Fact } from '../components/admin/plugin-facts'
import { Advisories } from '../components/admin/plugin-safety'
import { usePluginReview } from '../components/admin/use-plugin-review'
import { fetchAdminRuntimeJson } from '../lib/admin-p4'
import type { MarketPlugin } from '../lib/market'
import { marketEdition, requireClientMarket } from '../lib/market.server'
import { formatBytes, localizedTitle } from '../lib/plugin-install'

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
	const revalidator = useRevalidator()
	return (
		<div className="flex flex-col gap-4">
			<Crumbs
				className=""
				items={[
					{ label: t`插件市场`, to: '/admin/market' },
					{ label: localizedTitle(plugin?.title, i18n.locale) ?? id },
				]}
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
				<MarketPluginView plugin={plugin} publicPage={publicPage} />
			)}
		</div>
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

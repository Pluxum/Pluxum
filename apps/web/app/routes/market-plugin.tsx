import { Trans, useLingui } from '@lingui/react/macro'
import type { MarketPlugin } from '@pluxum/runtime'
import {
	ButtonAnchor,
	ButtonLink,
	Crumbs,
	Notice,
	PageHeader,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
} from '@pluxum/ui'
import { ChevronRight, CodeXml, Flag, Package, Plug, User, X } from 'lucide-react'
import { useState } from 'react'
import { data, useOutletContext } from 'react-router'

import type { Route } from './+types/market-plugin'
import type { PublicMarketOutletContext } from './market'
import { MarketMarks } from '../components/admin/market-parts'
import { Capabilities } from '../components/admin/plugin-facts'
import { Advisories } from '../components/admin/plugin-safety'
import {
	CopyBar,
	GithubMark,
	NpmMark,
	REGISTRY_REPO_URL,
	RegistryBadge,
} from '../components/market/public-market-parts'
import { i18nOfRoot } from '../lib/i18n'
import { readMarketPlugin, requirePublicMarket } from '../lib/market.server'
import { formatBytes, localizedTitle } from '../lib/plugin-install'
import { pageTitle } from '../lib/site'
import { defineStage } from '../lib/stage'

export const handle = defineStage({ layer: 'page', nav: true, aside: true, detail: true })

/** What is read, as opposed to the facts at its side: a line that stays readable, centred. */
const MAIN_COLUMN = 'mx-auto w-full min-w-0 max-w-[64rem]'
/** Versions shown before the rest is folded away. */
const VERSIONS_SHOWN = 5

export function meta({ loaderData, matches }: Route.MetaArgs): Route.MetaDescriptors {
	const root = matches[0].loaderData
	const locale = i18nOfRoot(root).locale
	const title = localizedTitle(loaderData?.plugin.title, locale) ?? loaderData?.plugin.id
	return [
		{ title: pageTitle(root, title) },
		...(loaderData?.plugin.description
			? [{ name: 'description', content: loaderData.plugin.description }]
			: []),
	]
}

export async function loader({ params }: Route.LoaderArgs) {
	const origin = requirePublicMarket()
	const plugin = await readMarketPlugin(origin, params.id)
	if (plugin === null) throw data(null, { status: 404 })
	return { plugin }
}

export default function PublicMarketPluginRoute({ loaderData }: Route.ComponentProps) {
	const { i18n, t } = useLingui()
	const outlet = useOutletContext<PublicMarketOutletContext | undefined>()
	const { plugin } = loaderData
	const { version, readme } = plugin
	const title = localizedTitle(plugin.title, i18n.locale) ?? plugin.id
	const closeHref = outlet?.closeHref ?? '/market'
	const reportHref = `${REGISTRY_REPO_URL}/issues/new?title=${encodeURIComponent(`[Report] ${plugin.package}`)}`

	return (
		<>
			<Crumbs
				className="mb-2 lg:hidden"
				items={[{ label: t`模块目录`, to: closeHref }, { label: title }]}
			/>
			<PageHeader
				title={title}
				actions={
					<>
						<ButtonAnchor href={reportHref} target="_blank" rel="noreferrer" tone="ghost" size="sm">
							<Flag aria-hidden size={14} />
							<Trans>举报</Trans>
						</ButtonAnchor>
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
				<div className="grid grid-cols-1 gap-6 @3xl/plugin:grid-cols-[minmax(0,1fr)_18rem] @3xl/plugin:grid-rows-[auto_1fr] @3xl/plugin:gap-x-10">
					<div className={`flex flex-col gap-6 ${MAIN_COLUMN}`}>
						<div className="flex flex-col gap-3">
							{plugin.description !== '' && (
								<p className="text-ink-strong text-heading break-words">{plugin.description}</p>
							)}
							<div className="text-ink-weak flex flex-wrap items-center gap-2.5 text-meta">
								<span>v{version}</span>
								{!plugin.reviewed && (
									<Tag>
										<Trans>未经人工审核</Trans>
									</Tag>
								)}
								<MarketMarks entry={plugin} />
								{plugin.hasBrowserCode && (
									<Tag icon={CodeXml}>
										<Trans>含前端代码</Trans>
									</Tag>
								)}
								{plugin.publishedAt !== null && <Timestamp iso={plugin.publishedAt} />}
							</div>
							<Advisories
								advisories={plugin.advisories.filter((advisory) => advisory.affectsCurrent)}
							/>
							<Advisories
								advisories={plugin.advisories.filter((advisory) => !advisory.affectsCurrent)}
								unaffected={version}
							/>
							{plugin.deprecated !== null && <Notice tone="warning">{plugin.deprecated}</Notice>}
						</div>
						<section>
							<SectionLabel>
								<Trans>安装</Trans>
							</SectionLabel>
							<CopyBar name={plugin.package} />
						</section>
						<section>
							<SectionLabel>
								<Trans>能力声明</Trans>
							</SectionLabel>
							<Capabilities capabilities={plugin.capabilities} />
						</section>
					</div>

					<div className="flex min-w-0 flex-col gap-6 @3xl/plugin:sticky @3xl/plugin:row-span-2 @3xl/plugin:self-start @3xl/plugin:overflow-y-auto @3xl/plugin:overscroll-contain @3xl/plugin:max-lg:top-[calc(var(--h-bar)+1.25rem)] @3xl/plugin:max-lg:max-h-[calc(100dvh-var(--h-bar)-2.5rem)] @3xl/plugin:lg:top-[calc(var(--h-pane-bar)+1.25rem)] @3xl/plugin:lg:max-h-[calc(100dvh-var(--h-pane-bar)-2.5rem)]">
						<section>
							<SectionLabel>
								<Trans>来源</Trans>
							</SectionLabel>
							<Source plugin={plugin} />
						</section>
						<section>
							<SectionLabel>
								<Trans>版本</Trans>
							</SectionLabel>
							<Versions versions={plugin.versions} />
						</section>
					</div>

					{readme !== null && readme.html !== null && (
						<Readme html={readme.html} truncated={readme.truncated} url={plugin.repositoryUrl} />
					)}
				</div>
			</div>
		</>
	)
}

function Source({ plugin }: { plugin: MarketPlugin }) {
	const { i18n } = useLingui()
	const { version, engine, repositoryUrl, publisher } = plugin
	const github =
		repositoryUrl === null
			? undefined
			: /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(repositoryUrl)?.[1]
	return (
		<ul className="flex flex-wrap gap-2">
			{repositoryUrl !== null && (
				<li className="flex max-w-full">
					<RegistryBadge
						icon={github === undefined ? <CodeXml aria-hidden size={13} /> : <GithubMark />}
						label={github === undefined ? <Trans>源代码</Trans> : 'GitHub'}
						href={repositoryUrl}
					>
						{github ?? repositoryUrl.replace(/^https?:\/\//, '')}
					</RegistryBadge>
				</li>
			)}
			<li className="flex max-w-full">
				<RegistryBadge
					icon={<NpmMark />}
					label="npm"
					href={`https://www.npmjs.com/package/${plugin.package}/v/${version}`}
				>
					v{version}
				</RegistryBadge>
			</li>
			<li className="flex max-w-full">
				<RegistryBadge icon={<Package aria-hidden size={13} />} label={<Trans>体积</Trans>}>
					{formatBytes(plugin.totalBytes, i18n.locale)}
				</RegistryBadge>
			</li>
			{engine !== null && (
				<li className="flex max-w-full">
					<RegistryBadge icon={<Plug aria-hidden size={13} />} label={<Trans>模块 API</Trans>}>
						{engine}
					</RegistryBadge>
				</li>
			)}
			{publisher !== null && (
				<li className="flex max-w-full">
					<RegistryBadge icon={<User aria-hidden size={13} />} label={<Trans>发布者</Trans>}>
						{publisher}
					</RegistryBadge>
				</li>
			)}
		</ul>
	)
}

function Versions({ versions }: Pick<MarketPlugin, 'versions'>) {
	const [all, setAll] = useState(false)
	const count = versions.length
	return (
		<Panel className="overflow-hidden">
			<ul className="divide-line-soft max-h-96 divide-y overflow-y-auto">
				{(all ? versions : versions.slice(0, VERSIONS_SHOWN)).map((entry) => (
					<li key={entry.version} className="flex flex-wrap items-center gap-2 px-4 py-2">
						<span className="text-ink-strong">v{entry.version}</span>
						<MarketMarks entry={entry} />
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

/** The package's README, open until the reader folds it. `html` is sanitized by the registry. */
function Readme({
	html,
	truncated,
	url,
}: {
	html: string
	truncated: boolean
	url: string | null
}) {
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
				{truncated && url !== null && (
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

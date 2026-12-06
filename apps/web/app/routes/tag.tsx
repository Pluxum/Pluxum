import { msg } from '@lingui/core/macro'
import { Hash } from 'lucide-react'
import { useSearchParams } from 'react-router'
import { useLingui } from '@lingui/react/macro'

import type { Route } from './+types/tag'
import { NoteCard } from '../components/forum/note-card'
import { ThreadRow } from '../components/forum/rows'
import {
	FoldListButton,
	StageLink,
	StageSplit,
	useOpenThreadRef,
	useStageLinks,
} from '../components/stage/stage'
import { ButtonLink } from '../components/ui/button'
import { EmptyState, PageHeader, PaneBar, Panel } from '../components/ui/display'
import { Pager } from '../components/ui/pager'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { pageTitle } from '../lib/site'
import {
	defineStage,
	isDetailPath,
	LIST_PAGE_PARAM,
	listPageOf,
	listShouldRevalidate,
} from '../lib/stage'
import { TAG_ORDERS, tagOrderOf } from '../lib/tags'

/** `?order=new` lists the newest threads first; threads opened beside keep it. */
const TAG_CARRY = ['order'] as const

export const handle = defineStage({
	layer: 'list',
	nav: true,
	backLabel: msg`返回列表`,
	carry: TAG_CARRY,
})

export function meta({ loaderData, matches }: Route.MetaArgs): Route.MetaDescriptors {
	const root = matches[0].loaderData
	return [{ title: pageTitle(root, loaderData ? `#${loaderData.tag.name}#` : undefined) }]
}

/** A topic's page: 404 while Pluxum Tags is stopped, as for a topic nobody has used. */
export async function loader({ request, params, url: location }: Route.LoaderArgs) {
	const url = new URL(location)
	return orThrow(
		await forumApi.tagThreads(
			request,
			params.name,
			tagOrderOf(url),
			listPageOf(url, isDetailPath(url.pathname)),
		),
	)
}

export const shouldRevalidate = listShouldRevalidate(TAG_CARRY)

export default function Tag({ loaderData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const { tag, items, page, pageSize, total } = loaderData
	const name = `#${tag.name}#`
	const openRef = useOpenThreadRef()
	const { detail } = useStageLinks()
	const [params] = useSearchParams()
	const order = params.get('order') === 'new' ? 'new' : 'active'
	const base = `/tags/${encodeURIComponent(tag.name)}`
	const count = tag.threads

	return (
		<StageSplit label={t`话题 ${name}`} short={name}>
			{(detailOpen) => (
				<>
					{detailOpen ? (
						<PaneBar className="gap-2!">
							<StageLink
								to={base}
								prefetch="intent"
								className="text-ink-strong hover:text-accent inline-flex min-w-0 items-center gap-1.5 text-heading font-bold"
							>
								<Hash aria-hidden size={15} className="text-accent shrink-0" />
								<span className="truncate">{tag.name}</span>
							</StageLink>
							<span className="ml-auto flex shrink-0 items-center">
								<FoldListButton />
							</span>
						</PaneBar>
					) : (
						<PageHeader
							title={
								<span className="inline-flex items-center gap-1.5">
									<Hash aria-hidden size={18} className="text-accent shrink-0" />
									<span>{tag.name}</span>
								</span>
							}
						/>
					)}
					<div className="mb-3 flex items-center justify-between gap-2">
						<nav aria-label={t`排序`} className="flex items-center gap-1 text-meta">
							{TAG_ORDERS.map((option) => (
								<StageLink
									key={option.id}
									to={option.id === 'new' ? `${base}?order=new` : base}
									aria-current={option.id === order ? 'page' : undefined}
									className={`rounded-[2px] px-2 py-1 transition-colors ${
										option.id === order
											? 'bg-control text-ink-strong font-bold'
											: 'text-ink-weak hover:text-ink-strong'
									}`}
								>
									{i18n._(option.label)}
								</StageLink>
							))}
						</nav>
						<span className="text-ink-weak shrink-0 text-meta tabular-nums">{t`${count} 帖`}</span>
					</div>
					{items.length === 0 ? (
						<EmptyState
							icon={Hash}
							title={total > 0 ? t`本页无内容` : t`该话题下暂无帖子`}
							action={
								<ButtonLink to={total > 0 ? base : '/'} tone="secondary" size="sm">
									{total > 0 ? t`回到第一页` : t`返回首页`}
								</ButtonLink>
							}
						/>
					) : (
						<Panel
							as="ul"
							className="@container/threads divide-line divide-y max-lg:-mx-4 max-lg:rounded-none max-lg:border-x-0"
						>
							{items.map((thread) =>
								thread.kind === 'note' ? (
									<NoteCard
										key={thread.id}
										thread={thread}
										href={detail(thread.ref)}
										isActive={thread.ref === openRef || thread.id === openRef}
										category={thread.category}
									/>
								) : (
									<ThreadRow
										key={thread.id}
										thread={thread}
										href={detail(thread.ref)}
										isActive={thread.ref === openRef || thread.id === openRef}
										category={thread.category}
										time={order === 'new' ? 'created' : 'last'}
									/>
								),
							)}
						</Panel>
					)}
					<Pager page={page} pageSize={pageSize} total={total} paramName={LIST_PAGE_PARAM} />
				</>
			)}
		</StageSplit>
	)
}

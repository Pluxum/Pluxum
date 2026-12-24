import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { MessagesSquare } from 'lucide-react'
import { redirect, useLocation, useRouteLoaderData } from 'react-router'

import type { Route } from './+types/home-list'
import { useFeedActivity } from '../components/forum/feed-activity'
import { NewActivityPrompt } from '../components/forum/new-activity'
import { ThreadList } from '../components/forum/rows'
import {
	FoldListButton,
	StageLink,
	StageSplit,
	useOpenThreadRef,
	useStageLinks,
} from '../components/stage/stage'
import { EmptyState, Pager, PaneBar, SegmentNav } from '@pluxum/ui'
import { forumApi, orThrow } from '../lib/forum-api.server'
import {
	feedQuery,
	HOME_FEED_PARAMS,
	HOME_PAGE_SIZE,
	HOME_TABS,
	homeFeedHref,
	homeFeedOf,
	type HomeTab,
} from '../lib/home'
import {
	defineStage,
	isDetailPath,
	LIST_PAGE_PARAM,
	listPageOf,
	listShouldRevalidate,
	pagePathOf,
} from '../lib/stage'
import type { loader as rootLoader } from '../root'

export const handle = defineStage({
	layer: 'list',
	nav: true,
	carry: HOME_FEED_PARAMS,
	standsAt: '/',
	backLabel: msg`返回首页`,
})

/**
 * `/home`: the overview's feed as the list beside a thread opened from it. The overview itself
 * stays at `/`, which this path leads to when no thread is open.
 */
export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const viewer = await forumApi.meta(request)
	const feed = homeFeedOf(url, viewer.ok ? viewer.value.viewer.following : undefined)
	if (!isDetailPath(pagePathOf(url))) {
		const page = listPageOf(url, false)
		const target = new URL(homeFeedHref(feed), url)
		if (page > 1) target.searchParams.set('page', String(page))
		throw redirect(`${target.pathname}${target.search}`)
	}
	return {
		threads: orThrow(
			await forumApi.recentThreads(request, listPageOf(url, true), HOME_PAGE_SIZE, feedQuery(feed)),
		),
		feed,
	}
}

// Switching threads beside the feed keeps it as it is.
export const shouldRevalidate = listShouldRevalidate(HOME_FEED_PARAMS)

export default function HomeList({ loaderData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const { threads, feed } = loaderData
	const { stage, detail } = useStageLinks()
	const openRef = useOpenThreadRef()
	const { pathname, search } = useLocation()
	const activity = useFeedActivity(feed, threads)
	const following =
		useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer.following.available === true
	// Another feed in the column, the same thread beside it.
	const besideThread = (tab: HomeTab) => {
		const query = new URLSearchParams(search)
		for (const name of [...HOME_FEED_PARAMS, LIST_PAGE_PARAM]) query.delete(name)
		if (tab !== 'latest') query.set('tab', tab)
		return query.size > 0 ? `${pathname}?${query}` : pathname
	}
	return (
		<StageSplit label={t`概览`}>
			{() => (
				<>
					<PaneBar className="gap-2!">
						<StageLink
							to={stage.listHref ?? '/'}
							prefetch="intent"
							className="text-ink-strong hover:text-accent min-w-0 truncate text-heading font-bold"
						>
							<Trans>概览</Trans>
						</StageLink>
						<span className="ml-auto flex shrink-0 items-center">
							<FoldListButton />
						</span>
					</PaneBar>
					<SegmentNav
						column
						label={t`信息流`}
						name="home-list-feed"
						items={HOME_TABS.filter(({ id }) => id !== 'following' || following).map((tab) => ({
							to: besideThread(tab.id),
							active: tab.id === feed.tab,
							content: i18n._(tab.label),
						}))}
					/>
					<NewActivityPrompt {...activity} reveal="top" />
					{threads.items.length === 0 ? (
						<EmptyState
							icon={MessagesSquare}
							title={feed.tab === 'following' ? t`暂无关注内容` : t`暂无讨论`}
						/>
					) : (
						<ThreadList
							items={threads.items}
							hrefOf={(thread) => detail(thread.ref)}
							activeRef={openRef}
							categoryOf={(thread) => thread.category}
							time={feed.tab === 'latest' && feed.order === 'new' ? 'created' : 'last'}
						/>
					)}
					<Pager
						page={threads.page}
						pageSize={threads.pageSize}
						total={threads.total}
						paramName={LIST_PAGE_PARAM}
					/>
				</>
			)}
		</StageSplit>
	)
}

import type { ThreadDto } from '@pluxum/domain'
import { useLingui } from '@lingui/react/macro'
import { useRevalidator } from 'react-router'

import {
	activityLabelCount,
	listActivityPath,
	newestInstant,
	parseListActivity,
	useActivity,
} from '../../lib/activity'
import type { HomeFeed } from '../../lib/home'

/**
 * 「N 条新内容」 of the overview's feed: what others wrote since the newest entry shown. Only on the
 * first page, where it would appear, and not under 「热门」, whose order is not by time.
 */
export function useFeedActivity(
	feed: HomeFeed,
	threads: Readonly<{ items: readonly ThreadDto[]; page: number }>,
): Readonly<{ label: string | null; onLoad: () => Promise<void> }> {
	const { t } = useLingui()
	const revalidator = useRevalidator()
	const sort = feed.tab === 'latest' ? feed.order : 'active'
	const since = newestInstant(
		threads.items.map((item) => (sort === 'new' ? item.createdAt : item.lastPostAt)),
	)
	const { activity, dismiss } = useActivity(
		feed.tab !== 'hot' && threads.page === 1
			? listActivityPath(since, { sort, scope: feed.tab === 'following' ? 'following' : 'all' })
			: null,
		parseListActivity,
	)
	const newCount = activity === null ? '' : activityLabelCount(activity.count)
	return {
		label: activity === null ? null : t`${newCount} 条新内容`,
		onLoad: async () => {
			await revalidator.revalidate()
			dismiss()
		},
	}
}

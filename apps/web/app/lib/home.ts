// The overview page's feed: three tabs, 「最新」 / 「热门」 / 「关注」, and for 「最新」 a second
// choice of order (latest activity, or newly started).

import type { ViewerDto } from '@pluxum/domain'
import { msg } from '@lingui/core/macro'

import { LIST_PAGE_PARAM, stageDetailHref } from './stage'

export const HOME_TABS = [
	{ id: 'latest', label: msg`最新` },
	{ id: 'hot', label: msg`热门` },
	{ id: 'following', label: msg({ message: '关注', context: 'home feed tab' }) },
] as const

export type HomeTab = (typeof HOME_TABS)[number]['id']

export const LATEST_ORDERS = [
	{ id: 'active', label: msg`最近回复` },
	{ id: 'new', label: msg`新发布` },
] as const

export type LatestOrder = (typeof LATEST_ORDERS)[number]['id']

export type HomeFeed = Readonly<{ tab: HomeTab; order: LatestOrder }>

/** What the API is asked for a feed: its `sort`, and `scope` for 「关注」. */
export function feedQuery(feed: HomeFeed): Readonly<{
	sort: 'active' | 'new' | 'hot'
	scope: 'all' | 'following'
}> {
	if (feed.tab === 'following') return { sort: 'active', scope: 'following' }
	if (feed.tab === 'hot') return { sort: 'hot', scope: 'all' }
	return { sort: feed.order, scope: 'all' }
}

/**
 * The feed a URL asks for. `?tab=` names it (`order=new` for 「最新」 by start); links from before
 * the tabs used `?sort=active|new|hot` and still work. Without either it is 「最新」, so what was
 * just posted is in view. 「关注」 without a follow plugin, or for a guest, falls back to 「最新」.
 */
export function homeFeedOf(url: URL, following: ViewerDto['following'] | undefined): HomeFeed {
	const params = url.searchParams
	const order: LatestOrder = params.get('order') === 'new' ? 'new' : 'active'
	const asked = HOME_TABS.find((tab) => tab.id === params.get('tab'))?.id
	const legacy = params.get('sort')
	const tab: HomeTab = asked ?? (legacy === 'hot' ? 'hot' : 'latest')
	if (tab === 'following' && following?.available !== true) return { tab: 'latest', order }
	return { tab, order: asked === undefined && legacy === 'new' ? 'new' : order }
}

/** The URL of a feed; the default one, 「最新」 by latest reply, is the bare `/`. */
export function homeFeedHref(feed: HomeFeed): string {
	if (feed.tab === 'latest') return feed.order === 'new' ? '/?tab=latest&order=new' : '/'
	return `/?tab=${feed.tab}`
}

/** Page size of the overview feed. */
export const HOME_PAGE_SIZE = 20

/** The feed as the list beside a thread opened from it: `/home/t/:id`. On its own it is `/`. */
export const HOME_LIST_PATH = '/home'

/** Query parameters that say which feed it is. */
export const HOME_FEED_PARAMS = ['tab', 'order'] as const

/** Opens a thread beside the feed, on the page it was listed on. */
export function homeThreadHref(feed: HomeFeed, page: number, threadRef: string): string {
	const query = new URLSearchParams(homeFeedHref(feed).slice('/?'.length))
	if (page > 1) query.set(LIST_PAGE_PARAM, String(page))
	const listKey = query.size > 0 ? `${HOME_LIST_PATH}?${query}` : HOME_LIST_PATH
	return stageDetailHref({ listPath: HOME_LIST_PATH, listKey }, threadRef)
}

/** The overview, or a thread opened from it. */
export function isHomePath(pathname: string | undefined): boolean {
	return pathname === '/' || pathname?.startsWith(`${HOME_LIST_PATH}/`) === true
}

import type { NotificationDto, NotificationPageDto } from '@pluxum/domain'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRevalidator } from 'react-router'
import { useLingui } from '@lingui/react/macro'

import { useNotificationsUnread } from '@pluxum/sdk/web'
import { getForumJson, postExtJson } from '@pluxum/ui'

export const EXT_ID = 'forum-notifications'

function fetchPage(unreadOnly: boolean, page: number): Promise<NotificationPageDto> {
	const query = new URLSearchParams()
	if (unreadOnly) query.set('unreadOnly', 'true')
	if (page > 1) query.set('page', String(page))
	const suffix = query.size === 0 ? '' : `?${query}`
	return getForumJson<NotificationPageDto>(`/ext/${EXT_ID}/list${suffix}`)
}

/** Marks one notification read, or all of them; throws the API's own message. */
export function useMarkNotifications() {
	const { i18n } = useLingui()
	return useCallback(
		(id: string) =>
			id === 'all'
				? postExtJson(EXT_ID, 'mark-all-read', {}, { i18n, keepalive: true })
				: postExtJson(EXT_ID, 'mark-read', { id }, { i18n, keepalive: true }),
		[i18n],
	)
}

export type NotificationFeed = Readonly<{
	/** Null until the first page has arrived. */
	page: NotificationPageDto | null
	loading: boolean
	markingAll: boolean
	failed: boolean
	/** What a failed "mark read" said. */
	error: string | undefined
	hasMore: boolean
	reload: () => void
	loadMore: () => void
	markRead: (item: NotificationDto) => void
	markAllRead: () => void
}>

/**
 * The signed-in member's notifications in the browser, for what opens over a page (the side panel
 * and the phone's bell). Loads while `enabled`, and again when the unread count of the page moves.
 * Reading one shows at once; the API's answer then refreshes the badges.
 */
export function useNotificationFeed(enabled: boolean, unreadOnly = false): NotificationFeed {
	const { t } = useLingui()
	const { revalidate } = useRevalidator()
	const mark = useMarkNotifications()
	const badge = useNotificationsUnread()
	const [page, setPage] = useState<NotificationPageDto | null>(null)
	const [loading, setLoading] = useState(false)
	const [markingAll, setMarkingAll] = useState(false)
	const [failed, setFailed] = useState(false)
	const [error, setError] = useState<string | undefined>()
	const [asked, setAsked] = useState(0)
	// Only the latest request may land: a filter change overtakes a slow answer.
	const latest = useRef(0)
	// Wait for in-flight mark requests to settle before reloading on badge drift.
	const pendingMarks = useRef(0)

	const load = useCallback(
		async (number: number) => {
			const request = ++latest.current
			setLoading(true)
			setFailed(false)
			try {
				const next = await fetchPage(unreadOnly, number)
				if (request !== latest.current) return
				setPage((current) => {
					if (number === 1 || current === null) return next
					const known = new Set(current.items.map((item) => item.id))
					return {
						...next,
						items: [...current.items, ...next.items.filter((item) => !known.has(item.id))],
					}
				})
			} catch {
				if (request === latest.current) setFailed(true)
			} finally {
				if (request === latest.current) setLoading(false)
			}
		},
		[unreadOnly],
	)

	useEffect(() => {
		if (!enabled) return undefined
		// oxlint-disable-next-line react/set-state-in-effect -- loading starts with the request it reports on.
		void load(1)
		return () => {
			latest.current += 1
		}
		// oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-effect-dependencies -- an explicit reload asks again.
	}, [enabled, load, asked])

	// The badge moved for another reason than what was read here: something new came in.
	const counted = page?.unreadCount
	const countedRef = useRef(counted)
	useEffect(() => {
		countedRef.current = counted
	}, [counted])
	useEffect(() => {
		if (
			!enabled ||
			pendingMarks.current > 0 ||
			countedRef.current === undefined ||
			countedRef.current === badge
		) {
			return
		}
		// oxlint-disable-next-line react/set-state-in-effect -- see above.
		void load(1)
	}, [enabled, load, badge])

	async function settle(id: string) {
		if (id === 'all' && markingAll) return
		setError(undefined)
		if (id === 'all') setMarkingAll(true)
		pendingMarks.current += 1
		setPage((current) => {
			if (current === null) return null
			const reads = (item: NotificationDto) => !item.read && (id === 'all' || item.id === id)
			const count = current.items.filter(reads).length
			return {
				...current,
				items: current.items.map((item) => (reads(item) ? { ...item, read: true } : item)),
				unreadCount: id === 'all' ? 0 : Math.max(0, current.unreadCount - count),
			}
		})
		try {
			await mark(id)
			await revalidate()
		} catch (caught) {
			setError(
				caught instanceof Error && caught.message !== '' ? caught.message : t`操作失败，请重试`,
			)
			setAsked((count) => count + 1)
		} finally {
			pendingMarks.current = Math.max(0, pendingMarks.current - 1)
			if (id === 'all') setMarkingAll(false)
		}
	}

	return {
		page,
		loading,
		markingAll,
		failed,
		error,
		hasMore: page !== null && page.page * page.pageSize < page.total,
		reload: () => setAsked((count) => count + 1),
		loadMore: () => {
			if (page !== null && !loading) void load(page.page + 1)
		},
		markRead: (item) => {
			if (!item.read) void settle(item.id)
		},
		markAllRead: () => void settle('all'),
	}
}

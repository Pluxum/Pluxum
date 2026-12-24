import { loginHref, type NotificationPageDto } from '@pluxum/domain'
import { Bell, LogIn } from 'lucide-react'
import { useState } from 'react'
import { useRevalidator } from 'react-router'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import {
	defineWebPluginPage,
	SidePanes,
	useMeta,
	useSetSidePanel,
	type WebPluginPageProps,
} from '@pluxum/sdk/web'
import { ButtonAnchor, EmptyState, FormError, PageHeader, Pager } from '@pluxum/ui'

import { EXT_ID, useMarkNotifications } from './feed.ts'
import {
	NotificationRows,
	NotificationsFilter,
	NotificationsHead,
	NotificationsPanel,
} from './panel.tsx'

/** What the page shows: the visitor's notifications, or the sign-in prompt. */
export type NotificationsPageData = Readonly<{
	unreadOnly: boolean
	/** Null: nobody is signed in. */
	notifications: NotificationPageDto | null
}>

/** Whether a `/notifications` URL asks for the unread ones only (`?unread=1`, or the older `?unreadOnly=`). */
function parseUnreadOnly(url: URL): boolean {
	const raw = url.searchParams.get('unread') ?? url.searchParams.get('unreadOnly')
	return raw === '1' || raw === 'true'
}

/**
 * The whole page on a phone. On wide screens it is where a link to the notifications lands: the
 * same column as the panel, which takes over once one of them is opened.
 */
function NotificationsPage({ data }: WebPluginPageProps<NotificationsPageData>) {
	const auth = useMeta()?.auth
	const { t } = useLingui()
	const { revalidate } = useRevalidator()
	const mark = useMarkNotifications()
	const setSidePanel = useSetSidePanel()
	const { unreadOnly, notifications } = data
	const [markingAll, setMarkingAll] = useState(false)
	const [error, setError] = useState<string | undefined>()

	if (notifications === null) {
		return (
			<SidePanes label={t`通知`} aside={null} open>
				<PageHeader title={t`通知`} />
				<EmptyState
					icon={LogIn}
					title={t`请先登录`}
					action={
						auth?.loginAvailable === true ? (
							<ButtonAnchor href={loginHref(auth, '/notifications')} tone="primary" size="sm">
								<Trans>登录</Trans>
							</ButtonAnchor>
						) : undefined
					}
				/>
			</SidePanes>
		)
	}

	async function markRead(id: string) {
		setError(undefined)
		try {
			await mark(id)
			await revalidate()
		} catch (caught) {
			setError(
				caught instanceof Error && caught.message !== '' ? caught.message : t`操作失败，请重试`,
			)
		}
	}

	const { items, unreadCount } = notifications
	return (
		<SidePanes
			label={t`通知`}
			open={false}
			aside={
				<>
					<NotificationsHead
						unread={unreadCount}
						markingAll={markingAll}
						onMarkAll={() => {
							setMarkingAll(true)
							void markRead('all').finally(() => setMarkingAll(false))
						}}
					/>
					<NotificationsFilter unread={unreadCount} unreadOnly={unreadOnly} />
					<FormError message={error} />
					{items.length === 0 ? (
						<p className="text-ink-weak py-10 text-center text-ui">
							{unreadOnly ? <Trans>暂无未读</Trans> : <Trans>暂无通知</Trans>}
						</p>
					) : (
						<NotificationRows
							items={items}
							onOpen={(item) => {
								setSidePanel('/notifications')
								if (!item.read) void mark(item.id).catch(() => undefined)
							}}
							onMarkRead={(item) => void markRead(item.id)}
						/>
					)}
					<Pager
						page={notifications.page}
						pageSize={notifications.pageSize}
						total={notifications.total}
					/>
				</>
			}
		>
			<div className="pt-[20vh]">
				<EmptyState icon={Bell} title={t`选择一条通知`} />
			</div>
		</SidePanes>
	)
}

/**
 * `/notifications`: the signed-in member's notifications, filtered and paged by the URL
 * (`?unread=1`, `?page=`), or the sign-in prompt. The navigation opens its panel on wide screens. 404 while Pluxum Notifications is stopped.
 */
export const notificationsPage = defineWebPluginPage<NotificationsPageData>({
	path: '/notifications',
	nav: true,
	aside: true,
	panel: NotificationsPanel,
	async loader({ url, page, api, meta, i18n }) {
		const title = tm(i18n)`通知`
		const unreadOnly = parseUnreadOnly(url)
		if (meta.viewer.user === null) return { data: { unreadOnly, notifications: null }, title }
		const query = new URLSearchParams()
		if (unreadOnly) query.set('unreadOnly', 'true')
		if (page > 1) query.set('page', String(page))
		const suffix = query.size === 0 ? '' : `?${query}`
		const result = await api.call<NotificationPageDto>(`/ext/${EXT_ID}/list${suffix}`)
		if (!result.ok && (result.status === 401 || result.error.code === 'unauthenticated')) {
			return { data: { unreadOnly, notifications: null }, title }
		}
		return { data: { unreadOnly, notifications: api.orThrow(result) }, title }
	},
	component: NotificationsPage,
})

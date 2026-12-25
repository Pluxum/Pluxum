import type { NotificationDto } from '@pluxum/domain'
import { CheckCheck, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'

import type { WebPluginPanelProps } from '@pluxum/sdk/web'
import { Button, FormError, IconButton, PageHeader, SegmentCount, SegmentNav } from '@pluxum/ui'

import { useNotificationFeed } from './feed.ts'
import { NotificationRow } from './row.tsx'

/** The head of the notifications column: its name, 「全部标为已读」 and what else belongs there. */
export function NotificationsHead({
	unread,
	markingAll = false,
	onMarkAll,
	children,
}: {
	unread: number
	markingAll?: boolean
	onMarkAll: () => void
	children?: ReactNode
}) {
	const { t } = useLingui()
	return (
		<PageHeader
			title={t`通知`}
			actions={
				<div className="flex items-center">
					{unread > 0 && (
						<IconButton label={t`全部标为已读`} isPending={markingAll} onPress={onMarkAll}>
							<CheckCheck aria-hidden />
						</IconButton>
					)}
					{children}
				</div>
			}
		/>
	)
}

/** 全部 / 未读, under the head: links on the page, buttons in the panel. */
export function NotificationsFilter({
	unread,
	unreadOnly,
	onSelect,
}: {
	unread: number
	unreadOnly: boolean
	onSelect?: (unreadOnly: boolean) => void
}) {
	const { t } = useLingui()
	const choice = (only: boolean, to: string) =>
		onSelect === undefined ? { to } : { id: to, onSelect: () => onSelect(only) }
	return (
		<SegmentNav
			column
			label={t`通知筛选`}
			name="notifications-filter"
			items={[
				{
					...choice(false, '/notifications'),
					active: !unreadOnly,
					content: <Trans>全部</Trans>,
				},
				{
					...choice(true, '/notifications?unread=1'),
					active: unreadOnly,
					content: (
						<>
							<Trans>未读</Trans>
							<SegmentCount count={unread} />
						</>
					),
				},
			]}
		/>
	)
}

/** The list itself, flush with the column's edges on phones and inset like the rail's rows beside it. */
export function NotificationRows({
	items,
	openId,
	onOpen,
	onMarkRead,
}: {
	items: readonly NotificationDto[]
	openId?: string | undefined
	onOpen: (item: NotificationDto) => void
	onMarkRead: (item: NotificationDto) => void
}) {
	return (
		<ol className="max-lg:divide-line-soft -mx-4 max-lg:divide-y lg:-mx-2 lg:space-y-0.5">
			{items.map((item) => (
				<NotificationRow
					key={item.id}
					item={item}
					active={item.id === openId}
					onOpen={() => onOpen(item)}
					onMarkRead={() => onMarkRead(item)}
				/>
			))}
		</ol>
	)
}

/**
 * The notifications beside whatever is on screen: opening one changes the page and leaves the list,
 * so several can be gone through in a row.
 */
export function NotificationsPanel({ onClose }: WebPluginPanelProps) {
	const { t } = useLingui()
	const [unreadOnly, setUnreadOnly] = useState(false)
	const [openId, setOpenId] = useState<string | undefined>()
	const feed = useNotificationFeed(true, unreadOnly)
	const { page } = feed
	const unread = page?.unreadCount ?? 0
	return (
		<>
			<NotificationsHead unread={unread} markingAll={feed.markingAll} onMarkAll={feed.markAllRead}>
				<IconButton label={t`关闭通知`} onPress={onClose}>
					<X aria-hidden />
				</IconButton>
			</NotificationsHead>
			<NotificationsFilter unread={unread} unreadOnly={unreadOnly} onSelect={setUnreadOnly} />
			<FormError message={feed.error} />
			{page !== null && page.items.length > 0 && (
				<NotificationRows
					items={page.items}
					openId={openId}
					onOpen={(item) => {
						setOpenId(item.id)
						feed.markRead(item)
					}}
					onMarkRead={feed.markRead}
				/>
			)}
			{page !== null && page.items.length === 0 && !feed.loading && (
				<p className="text-ink-weak py-10 text-center text-ui">
					{unreadOnly ? <Trans>暂无未读</Trans> : <Trans>暂无通知</Trans>}
				</p>
			)}
			{page === null && feed.loading && (
				<p role="status" className="text-ink-weak py-10 text-center text-ui">
					<Trans>加载中…</Trans>
				</p>
			)}
			{feed.failed && (
				<div className="flex flex-col items-center gap-2 py-6 text-center">
					<p className="text-danger text-ui">
						<Trans>加载失败</Trans>
					</p>
					<Button size="sm" tone="secondary" onPress={feed.reload}>
						<Trans>重试</Trans>
					</Button>
				</div>
			)}
			{feed.hasMore && !feed.failed && (
				<div className="flex justify-center pt-3">
					<Button size="sm" tone="ghost" isPending={feed.loading} onPress={feed.loadMore}>
						<Trans>更早的通知</Trans>
					</Button>
				</div>
			)}
		</>
	)
}

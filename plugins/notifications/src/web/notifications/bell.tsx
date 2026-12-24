import { formatUnreadBadge, type MetaDto } from '@pluxum/domain'
import { Bell } from 'lucide-react'
import { useState } from 'react'
import { useLocation } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { useNotificationsNarrow, useNotificationsUnread, useViewer } from '@pluxum/sdk/web'
import { BottomSheet, Button, FormError, KeyboardScope, Popover, StageLink } from '@pluxum/ui'

import { useNotificationFeed } from './feed.ts'
import { NotificationRows } from './panel.tsx'

/**
 * `shell.actions`: top-bar notification bell with unread badge. Mounted only while
 * `forum-notifications` is running and shown only when a user is signed in. Pressing it opens the
 * latest notifications in a popover; the full list stays at `/notifications`.
 */
export function NotificationBell({ meta }: { meta: MetaDto | null }) {
	const { t } = useLingui()
	const viewer = useViewer()
	const unread = useNotificationsUnread()
	const location = useLocation()
	const [open, setOpen] = useState(false)
	const narrow = useNotificationsNarrow()
	const feed = useNotificationFeed(open)

	// Close the popover whenever the page changes underneath it.
	const pageKey = `${location.pathname}${location.search}`
	const [trackedPage, setTrackedPage] = useState(pageKey)
	if (trackedPage !== pageKey) {
		setTrackedPage(pageKey)
		if (open) setOpen(false)
	}

	const user = meta?.viewer.user ?? viewer?.user
	if (!user) return null

	const badge = formatUnreadBadge(unread)
	const active = open || location.pathname === '/notifications'
	const label = unread > 0 ? t`通知（${unread} 条未读）` : t`通知`

	const { page } = feed
	const unreadCount = page?.unreadCount ?? 0

	const trigger = (
		<Button
			tone="ghost"
			data-testid="notification-bell"
			aria-label={label}
			className={`button--icon-only relative ${active ? 'bg-selected text-ink-strong' : 'text-ink-weak hover:text-ink-strong'}`}
			{...{ title: label }}
			{...(narrow ? { onPress: () => setOpen(true) } : {})}
		>
			<Bell aria-hidden />
			{badge !== null && (
				<span
					key={badge}
					data-testid="notification-unread-badge"
					className="bg-accent text-page animate-pop-in absolute top-0.5 right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-[2px] px-1 text-micro leading-none font-bold tabular-nums"
				>
					{badge}
				</span>
			)}
		</Button>
	)

	const unreadNote = unreadCount > 0 && (
		<span className="text-ink-weak font-normal tabular-nums">{t`${unreadCount} 条未读`}</span>
	)
	const markAllButton = unreadCount > 0 && (
		<Button tone="ghost" size="sm" onPress={feed.markAllRead}>
			<Trans>全部已读</Trans>
		</Button>
	)
	const listBody = (
		<div className="min-h-0 flex-1 overflow-y-auto px-4 py-1 lg:px-3">
			<FormError message={feed.error} />
			{page !== null && page.items.length > 0 ? (
				<NotificationRows
					items={page.items}
					onOpen={(item) => {
						feed.markRead(item)
						setOpen(false)
					}}
					onMarkRead={feed.markRead}
				/>
			) : feed.failed ? (
				<div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
					<p className="text-danger text-ui">
						<Trans>加载失败</Trans>
					</p>
					<Button size="sm" tone="secondary" onPress={feed.reload}>
						<Trans>重试</Trans>
					</Button>
				</div>
			) : (
				<p className="text-ink-weak px-3 py-8 text-center text-ui">
					{page === null ? <Trans>加载中…</Trans> : <Trans>暂无通知</Trans>}
				</p>
			)}
		</div>
	)
	const allLink = (
		<StageLink
			to="/notifications"
			onClick={() => setOpen(false)}
			className="border-line text-ink-weak hover:bg-hover hover:text-ink-strong flex h-11 shrink-0 items-center justify-center border-t text-ui"
		>
			<Trans>查看全部通知</Trans>
		</StageLink>
	)

	// Phones: a bottom sheet, like every other overlay there (category switcher, reply), in thumb reach.
	if (narrow) {
		return (
			<>
				{trigger}
				<BottomSheet
					isOpen={open}
					onOpenChange={setOpen}
					title={t`通知`}
					bodyClassName="flex min-h-0 flex-1 flex-col"
				>
					{(unreadNote || markAllButton) && (
						<div className="border-line flex h-11 shrink-0 items-center justify-between gap-2 border-b pr-2.5 pl-4 text-ui">
							{unreadNote || <span />}
							{markAllButton}
						</div>
					)}
					{listBody}
					{allLink}
				</BottomSheet>
			</>
		)
	}

	return (
		<Popover isOpen={open} onOpenChange={setOpen}>
			{trigger}
			<Popover.Content
				placement="bottom end"
				className="w-[min(24rem,calc(100vw-1rem))] overflow-hidden p-0"
			>
				<Popover.Dialog
					aria-label={t`通知`}
					className="flex max-h-[min(32rem,70dvh)] flex-col p-0 outline-none"
				>
					<KeyboardScope>
						<div className="border-line flex h-11 shrink-0 items-center justify-between gap-2 border-b pr-1.5 pl-3">
							<p className="text-ink-strong flex items-center gap-1.5 text-ui font-bold">
								<Trans>通知</Trans>
								{unreadNote}
							</p>
							{markAllButton}
						</div>
						{listBody}
						{allLink}
					</KeyboardScope>
				</Popover.Dialog>
			</Popover.Content>
		</Popover>
	)
}

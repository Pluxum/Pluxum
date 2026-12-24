import { resolveNotificationHref, type NotificationDto } from '@pluxum/domain'
import { Bell, Check } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'

import { NotificationsUserAvatar } from '@pluxum/sdk/web'
import { MetaItem, MetaList, StageLink, Timestamp } from '@pluxum/ui'

/**
 * One notification in a narrow list (the notifications column and the phone's sheet). The row opens
 * what it is about and reads it; the dot at its end reads it without leaving.
 */
export function NotificationRow({
	item,
	active = false,
	onOpen,
	onMarkRead,
}: {
	item: NotificationDto
	/** What it is about is on screen beside the list. */
	active?: boolean
	/** The row was opened. Not called for one that leads nowhere. */
	onOpen: () => void
	onMarkRead: () => void
}) {
	const { t } = useLingui()
	const href = resolveNotificationHref(item)
	const body = (
		<>
			{item.actor !== null ? (
				<span className="mt-0.5 shrink-0">
					<NotificationsUserAvatar user={item.actor} size="sm" />
				</span>
			) : (
				<span
					aria-hidden
					className="border-line bg-control text-ink-weak mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-[2px] border"
				>
					<Bell size={12} />
				</span>
			)}
			<span className="min-w-0 flex-1">
				<span
					className={`line-clamp-2 text-ui leading-snug break-words ${item.read ? 'text-ink' : 'text-ink-strong font-bold'}`}
				>
					{!item.read && <span className="sr-only">{t`未读`} </span>}
					{item.title}
				</span>
				{item.body !== null && item.body !== '' && (
					<span className="text-ink-weak mt-0.5 line-clamp-1 text-meta break-words">
						{item.body}
					</span>
				)}
				<MetaList as="span" className="mt-1 text-meta">
					{item.actor !== null && (
						<MetaItem tone="primary" className="truncate">
							{item.actor.displayName}
						</MetaItem>
					)}
					<MetaItem tone="tertiary" className="shrink-0">
						<Timestamp iso={item.createdAt} />
					</MetaItem>
				</MetaList>
			</span>
		</>
	)
	const rowClass = `flex items-start gap-2.5 rounded-[2px] py-2.5 pr-9 pl-4 lg:pl-2 ${active ? 'bg-selected' : ''}`
	return (
		<li data-testid="notification-row" className="group/row relative">
			{href !== null ? (
				<StageLink
					to={href}
					data-thread-link
					aria-current={active ? 'page' : undefined}
					onClick={onOpen}
					className={`${rowClass} ${active ? '' : 'hover:bg-hover active:bg-pressed'}`}
				>
					{body}
				</StageLink>
			) : (
				<div className={rowClass}>{body}</div>
			)}
			{!item.read && (
				<button
					type="button"
					onClick={onMarkRead}
					aria-label={t`标为已读`}
					title={t`标为已读`}
					className="text-ink-weak hover:bg-control hover:text-ink-strong focus-visible:bg-control group/dot absolute top-1.5 right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-[2px]"
				>
					<span
						aria-hidden
						className="bg-accent size-2 rounded-full group-hover/dot:hidden group-focus-visible/dot:hidden"
					/>
					<Check
						aria-hidden
						size={14}
						className="hidden group-hover/dot:block group-focus-visible/dot:block"
					/>
				</button>
			)}
		</li>
	)
}

import type { I18n } from '@lingui/core'
import { t as tm } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import {
	isNoticeKey,
	resolveNotificationHref,
	type NoticeKey,
	type NoticeParams,
	type NotificationDto,
} from '@pluxum/domain'
import { Bell, Check } from 'lucide-react'

import { NotificationsUserAvatar } from '@pluxum/sdk/web'
import { MetaItem, MetaList, StageLink, Timestamp } from '@pluxum/ui'

type Params = NoticeParams | null | undefined

const text = (params: Params, name: string): string => {
	const value = params?.[name]
	return typeof value === 'string' ? value : ''
}

const NOTICE_TITLES: Readonly<Record<NoticeKey, (i18n: I18n, params: Params) => string>> = {
	'notice.reply.topic': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return tm(i18n)`${actor} 回复了你的主题《${title}》`
	},
	'notice.reply.note': (i18n, params) => {
		const actor = text(params, 'actor')
		return tm(i18n)`${actor} 回复了你的动态`
	},
	'notice.reply.in_topic': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return tm(i18n)`${actor} 在《${title}》中回复了你`
	},
	'notice.reply.in_note': (i18n, params) => {
		const actor = text(params, 'actor')
		return tm(i18n)`${actor} 在动态中回复了你`
	},
	'notice.mention.in_topic': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return tm(i18n)`${actor} 在《${title}》中提到了你`
	},
	'notice.mention.in_note': (i18n, params) => {
		const actor = text(params, 'actor')
		return tm(i18n)`${actor} 在动态中提到了你`
	},
	'notice.follow': (i18n, params) => {
		const actor = text(params, 'actor')
		return tm(i18n)`${actor} 关注了你`
	},
	'notice.accepted': (i18n, params) => {
		const actor = text(params, 'actor')
		return tm(i18n)`${actor} 采纳了你的回答`
	},
	'notice.quoted': (i18n, params) => {
		const actor = text(params, 'actor')
		return tm(i18n)`${actor} 转发了你的帖子`
	},
	'notice.collection': (i18n, params) => {
		const actor = text(params, 'actor')
		const name = text(params, 'name')
		return tm(i18n)`${actor} 的收藏夹「${name}」有新内容`
	},
	'notice.message': (i18n, params) => {
		const actor = text(params, 'actor')
		return tm(i18n)`${actor} 给你发了私信`
	},
	'notice.annotated': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return title
			? tm(i18n)`${actor} 批注了你在《${title}》中的帖子`
			: tm(i18n)`${actor} 批注了你的动态`
	},
	'notice.forked': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return tm(i18n)`${actor} 从你的回复分叉出了新主题《${title}》`
	},
	'notice.capsule_unlocked': (i18n, params) => {
		const title = text(params, 'title')
		return title ? tm(i18n)`时间胶囊《${title}》已解锁` : tm(i18n)`你关注的时间胶囊已解锁`
	},
	'notice.bounty_awarded': (i18n, params) => {
		const actor = text(params, 'actor')
		const amount = typeof params?.amount === 'number' ? params.amount : 0
		const title = text(params, 'title')
		return tm(i18n)`${actor} 采纳了你在《${title}》中的回答，获得 ${amount} 积分悬赏`
	},
	'notice.trust_upgraded': (i18n, params) => {
		const level = typeof params?.level === 'number' ? params.level : 0
		return tm(i18n)`你的信任等级已提升至 TL${level}`
	},
	'notice.capsule_failed': (i18n, params) => {
		const title = text(params, 'title')
		return title
			? tm(i18n)`时间胶囊《${title}》解锁失败，可在帖子下取回原文`
			: tm(i18n)`你的时间胶囊解锁失败，可在帖子下取回原文`
	},
	'notice.schedule_failed': (i18n, params) => {
		const title = text(params, 'title')
		return title ? tm(i18n)`定时发布《${title}》失败` : tm(i18n)`你的定时内容发布失败`
	},
}

function localizedNoticeTitle(i18n: I18n, item: NotificationDto): string {
	return isNoticeKey(item.titleKey)
		? NOTICE_TITLES[item.titleKey](i18n, item.titleParams)
		: item.title
}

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
	const { t, i18n } = useLingui()
	const href = resolveNotificationHref(item)
	const title = localizedNoticeTitle(i18n, item)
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
					{title}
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

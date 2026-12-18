import {
	classifyNotificationTarget,
	loginHref,
	resolveNotificationHref,
	type NotificationDto,
	type NotificationPageDto,
	type NotificationTargetKind,
} from '@pluxum/domain'
import { Bell, LogIn } from 'lucide-react'
import { useState } from 'react'
import { useRevalidator } from 'react-router'
import type { MessageDescriptor } from '@lingui/core'
import { msg, t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import { defineWebPluginPage, useMeta, UserAvatar, type WebPluginPageProps } from '@pluxum/sdk/web'
import {
	Button,
	ButtonAnchor,
	ButtonLink,
	EmptyState,
	FormError,
	HeadingCount,
	MetaItem,
	MetaList,
	PageHeader,
	Pager,
	Panel,
	postExtJson,
	SectionLabel,
	StageLink,
	Tag,
	Timestamp,
} from '@pluxum/ui'

const EXT_ID = 'forum-notifications'

const NOTIFICATION_ACTION_LABELS: Readonly<Record<NotificationTargetKind, MessageDescriptor>> = {
	post: msg`查看帖子`,
	profile: msg`查看主页`,
	message: msg`查看私信`,
	collection: msg`查看收藏夹`,
	other: msg`查看详情`,
}

/** What the page shows: the visitor's notifications, or the sign-in prompt. */
export type NotificationsPageData = Readonly<{
	unreadOnly: boolean
	/** Null: nobody is signed in. */
	notifications: NotificationPageDto | null
}>

/** Whether a `/notifications` URL asks for the unread ones only (`?unread=1`, or the older `?unreadOnly=`). */
export function parseUnreadOnly(url: URL): boolean {
	const raw = url.searchParams.get('unread') ?? url.searchParams.get('unreadOnly')
	return raw === '1' || raw === 'true'
}

function NotificationsPage({ data }: WebPluginPageProps<NotificationsPageData>) {
	const auth = useMeta()?.auth
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const { unreadOnly, notifications } = data
	const [markingAll, setMarkingAll] = useState(false)
	const [error, setError] = useState<string | undefined>()

	if (notifications === null) {
		return (
			<>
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
			</>
		)
	}

	const total = notifications.total

	async function markAllRead() {
		setMarkingAll(true)
		setError(undefined)
		try {
			await postExtJson(EXT_ID, 'mark-all-read', {}, { i18n })
			await revalidator.revalidate()
		} catch (caught) {
			setError(
				caught instanceof Error && caught.message !== '' ? caught.message : t`操作失败，请重试`,
			)
		} finally {
			setMarkingAll(false)
		}
	}

	return (
		<>
			<PageHeader
				title={t`通知`}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<div
							role="group"
							aria-label={t`通知筛选`}
							className="border-line bg-panel inline-flex rounded-[2px] border p-0.5 text-meta"
						>
							<StageLink
								to="/notifications"
								className={`rounded-[2px] px-2.5 py-1 ${
									!unreadOnly
										? 'bg-selected text-ink-strong font-bold'
										: 'text-ink-weak hover:text-ink-strong'
								}`}
							>
								<Trans>全部</Trans>
							</StageLink>
							<StageLink
								to="/notifications?unread=1"
								className={`flex items-center gap-1 rounded-[2px] px-2.5 py-1 ${
									unreadOnly
										? 'bg-selected text-ink-strong font-bold'
										: 'text-ink-weak hover:text-ink-strong'
								}`}
							>
								<span>
									<Trans>未读</Trans>
								</span>
								{notifications.unreadCount > 0 && (
									<span className="tabular-nums">({notifications.unreadCount})</span>
								)}
							</StageLink>
						</div>

						{notifications.unreadCount > 0 && (
							<Button
								tone="secondary"
								size="sm"
								isPending={markingAll}
								onPress={() => void markAllRead()}
							>
								<Trans>全部标为已读</Trans>
							</Button>
						)}
					</div>
				}
			/>

			{error !== undefined && (
				<div className="mb-6">
					<FormError message={error} />
				</div>
			)}

			{notifications.items.length === 0 ? (
				<EmptyState
					icon={Bell}
					title={unreadOnly ? t`暂无未读` : t`暂无通知`}
					action={
						unreadOnly ? (
							<ButtonLink to="/notifications" tone="secondary" size="sm">
								<Trans>查看全部通知</Trans>
							</ButtonLink>
						) : undefined
					}
				/>
			) : (
				<section>
					<SectionLabel>
						{unreadOnly ? t`未读通知` : t`全部通知`}
						<HeadingCount value={total} />
					</SectionLabel>
					<Panel as="ol" className="divide-line divide-y">
						{notifications.items.map((item) => (
							<NotificationRow key={item.id} item={item} onError={setError} />
						))}
					</Panel>
					<Pager
						page={notifications.page}
						pageSize={notifications.pageSize}
						total={notifications.total}
					/>
				</section>
			)}
		</>
	)
}

function NotificationRow({
	item,
	onError,
}: {
	item: NotificationDto
	onError: (message: string | undefined) => void
}) {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const [marking, setMarking] = useState(false)
	const isRead = item.read || marking
	const href = resolveNotificationHref(item)
	const actionLabel =
		href === null ? null : i18n._(NOTIFICATION_ACTION_LABELS[classifyNotificationTarget(href)])

	function markReadOnJump() {
		if (isRead) return
		void postExtJson(EXT_ID, 'mark-read', { id: item.id }, { keepalive: true }).catch(() => {})
	}

	async function markRead() {
		setMarking(true)
		onError(undefined)
		try {
			await postExtJson(EXT_ID, 'mark-read', { id: item.id }, { i18n })
			await revalidator.revalidate()
		} catch (caught) {
			onError(
				caught instanceof Error && caught.message !== '' ? caught.message : t`操作失败，请重试`,
			)
		} finally {
			setMarking(false)
		}
	}

	return (
		<li
			data-testid="notification-row"
			className={`flex flex-col gap-2 px-4 py-3.5 transition-colors sm:flex-row sm:items-start sm:justify-between ${
				isRead ? '' : 'bg-selected/40'
			}`}
		>
			<div className=" flex min-w-0 flex-1 items-start gap-3">
				{item.actor !== null ? (
					<StageLink to={`/u/${item.actor.handle}`} className="mt-0.5 shrink-0">
						<UserAvatar user={item.actor} size="md" />
					</StageLink>
				) : (
					<span
						aria-hidden
						className="border-line bg-control text-ink-weak mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-[2px] border"
					>
						<Bell size={14} />
					</span>
				)}

				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						{!isRead && (
							<Tag tone="accent">
								<Trans>未读</Trans>
							</Tag>
						)}
						{href !== null ? (
							<StageLink
								to={href}
								onClick={markReadOnJump}
								className={`hover:text-accent text-title leading-snug break-words ${
									isRead ? 'text-ink' : 'text-ink-strong font-bold'
								}`}
							>
								{item.title}
							</StageLink>
						) : (
							<span
								className={`text-title leading-snug break-words ${
									isRead ? 'text-ink' : 'text-ink-strong font-bold'
								}`}
							>
								{item.title}
							</span>
						)}
					</div>

					{item.body !== null && item.body !== '' && (
						<p className="text-ink-weak mt-1 line-clamp-2 text-ui leading-relaxed break-words">
							{item.body}
						</p>
					)}

					<MetaList className="mt-1.5 flex-wrap gap-y-1 text-meta">
						{item.actor !== null && (
							<MetaItem tone="primary">
								<StageLink to={`/u/${item.actor.handle}`} className="hover:underline">
									{item.actor.displayName}
								</StageLink>
							</MetaItem>
						)}
						<MetaItem tone="tertiary">
							<Timestamp iso={item.createdAt} />
						</MetaItem>
					</MetaList>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-1.5 self-end sm:self-center">
				{href !== null && actionLabel !== null && (
					<ButtonLink to={href} tone="ghost" size="sm" onClick={markReadOnJump}>
						{actionLabel}
					</ButtonLink>
				)}
				{!isRead && (
					<Button tone="ghost" size="sm" isPending={marking} onPress={() => void markRead()}>
						<Trans>标为已读</Trans>
					</Button>
				)}
			</div>
		</li>
	)
}

/**
 * `/notifications`: the signed-in member's notifications, filtered and paged by the URL
 * (`?unread=1`, `?page=`), or the sign-in prompt. 404 while Pluxum Notifications is stopped.
 */
export const notificationsPage = defineWebPluginPage<NotificationsPageData>({
	path: '/notifications',
	nav: true,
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

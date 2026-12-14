import type { NotificationDto } from '@pluxum/domain'
import { Bell, BellOff, LogIn } from 'lucide-react'
import { data, Form, useFetcher, useNavigation, useRouteLoaderData } from 'react-router'
import type { MessageDescriptor } from '@lingui/core'
import { msg, t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import type { Route } from './+types/notifications'
import { UserAvatar } from '../components/forum/user-avatar'
import { StageLink } from '../components/stage/stage'
import { Button, ButtonAnchor, ButtonLink } from '../components/ui/button'
import {
	EmptyState,
	FormError,
	HeadingCount,
	MetaItem,
	MetaList,
	PageHeader,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
} from '../components/ui/display'
import { Pager } from '../components/ui/pager'
import { forumApi, orThrow, pageParam, textField } from '../lib/forum-api.server'
import { defineStage } from '../lib/stage'
import {
	classifyNotificationTarget,
	resolveNotificationHref,
	type NotificationTargetKind,
} from '../slots/forum-notifications/href'
import { i18nOfRoot } from '../lib/i18n'
import { loginHref } from '../lib/login'
import type { loader as rootLoader } from '../root'
import { i18nFromRequest } from '../lib/i18n.server'
import { pageTitle } from '../lib/site'

export { classifyNotificationTarget, resolveNotificationHref }

const NOTIFICATION_ACTION_LABELS: Readonly<Record<NotificationTargetKind, MessageDescriptor>> = {
	post: msg`查看帖子`,
	profile: msg`查看主页`,
	message: msg`查看私信`,
	collection: msg`查看收藏夹`,
	other: msg`查看详情`,
}

export type ParsedNotificationsUrl = Readonly<{
	unreadOnly: boolean
	page: number
}>

/** Extracts filter and pagination state from a `/notifications` URL. */
export function parseNotificationsUrl(url: URL): ParsedNotificationsUrl {
	const rawUnread = url.searchParams.get('unread') ?? url.searchParams.get('unreadOnly')
	const rawPage = url.searchParams.get('page') ?? ''
	return {
		unreadOnly: rawUnread === '1' || rawUnread === 'true',
		page: /^[1-9]\d{0,5}$/.test(rawPage) ? Number(rawPage) : 1,
	}
}

export const handle = defineStage({ layer: 'page', nav: true })

export function meta({ matches }: Route.MetaArgs): Route.MetaDescriptors {
	return [{ title: pageTitle(matches[0].loaderData, tm(i18nOfRoot(matches[0].loaderData))`通知`) }]
}

export async function loader({ request }: Route.LoaderArgs) {
	const forumMeta = orThrow(await forumApi.meta(request))
	const { unreadOnly } = parseNotificationsUrl(new URL(request.url))
	const page = pageParam(request)
	const slotEnabled = forumMeta.uiSlots.some(
		(slot) => slot.slot === 'shell.actions' && slot.extId === 'forum-notifications',
	)

	if (!slotEnabled) {
		return {
			available: false as const,
			loggedIn: forumMeta.viewer.user !== null,
			loginAvailable: forumMeta.auth.loginAvailable,
			unreadOnly,
			notifications: null,
		}
	}

	if (forumMeta.viewer.user === null) {
		return {
			available: true as const,
			loggedIn: false as const,
			loginAvailable: forumMeta.auth.loginAvailable,
			unreadOnly,
			notifications: null,
		}
	}

	const result = await forumApi.notifications(request, { page, unreadOnly })
	if (!result.ok) {
		if (result.status === 404 || result.error.code === 'unavailable') {
			return {
				available: false as const,
				loggedIn: true as const,
				loginAvailable: forumMeta.auth.loginAvailable,
				unreadOnly,
				notifications: null,
			}
		}
		if (result.status === 401 || result.error.code === 'unauthenticated') {
			return {
				available: true as const,
				loggedIn: false as const,
				loginAvailable: forumMeta.auth.loginAvailable,
				unreadOnly,
				notifications: null,
			}
		}
		orThrow(result)
	}

	return {
		available: true as const,
		loggedIn: true as const,
		loginAvailable: forumMeta.auth.loginAvailable,
		unreadOnly,
		notifications: result.ok ? result.value : null,
	}
}

type ActionResponse =
	| Readonly<{ ok: true; error?: undefined }>
	| Readonly<{ ok: false; error: string }>

export async function action({ request }: Route.ActionArgs) {
	const form = await request.formData()
	const intent = textField(form, 'intent')

	if (intent === 'mark-all-read') {
		const result = await forumApi.markAllNotificationsRead(request)
		if (!result.ok) {
			const failure: ActionResponse = { ok: false, error: result.error.message }
			return data(failure, { status: result.status })
		}
		const success: ActionResponse = { ok: true }
		return success
	}

	if (intent === 'mark-read') {
		const id = textField(form, 'id')
		const result = await forumApi.markNotificationRead(request, id)
		if (!result.ok) {
			const failure: ActionResponse = { ok: false, error: result.error.message }
			return data(failure, { status: result.status })
		}
		const success: ActionResponse = { ok: true }
		return success
	}

	const failure: ActionResponse = {
		ok: false,
		error: tm(await i18nFromRequest(request))`不支持的通知操作`,
	}
	return data(failure, { status: 400 })
}

export default function NotificationsRoute({ loaderData, actionData }: Route.ComponentProps) {
	const rootAuth = useRouteLoaderData<typeof rootLoader>('root')?.meta?.auth
	const { t } = useLingui()
	const { available, loggedIn, loginAvailable, unreadOnly, notifications } = loaderData
	const total = notifications?.total ?? 0
	const navigation = useNavigation()
	const isMarkingAll =
		navigation.state === 'submitting' && navigation.formData?.get('intent') === 'mark-all-read'

	if (!available) {
		return (
			<>
				<PageHeader title={t`通知`} />
				<EmptyState
					icon={BellOff}
					title={t`通知功能未启用`}
					action={
						<ButtonLink to="/" tone="secondary" size="sm">
							<Trans>返回首页</Trans>
						</ButtonLink>
					}
				/>
			</>
		)
	}

	if (!loggedIn || notifications === null) {
		return (
			<>
				<PageHeader title={t`通知`} />
				<EmptyState
					icon={LogIn}
					title={t`请先登录`}
					action={
						loginAvailable ? (
							<ButtonAnchor href={loginHref(rootAuth, '/notifications')} tone="primary" size="sm">
								<Trans>登录</Trans>
							</ButtonAnchor>
						) : undefined
					}
				/>
			</>
		)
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
							<Form method="post">
								<input type="hidden" name="intent" value="mark-all-read" />
								<Button tone="secondary" size="sm" type="submit" isPending={isMarkingAll}>
									<Trans>全部标为已读</Trans>
								</Button>
							</Form>
						)}
					</div>
				}
			/>

			{actionData?.error !== undefined && (
				<div className="mb-6">
					<FormError message={actionData.error} />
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
							<NotificationRow key={item.id} item={item} />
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

function NotificationRow({ item }: { item: NotificationDto }) {
	const { i18n } = useLingui()
	const fetcher = useFetcher<ActionResponse>()
	const isMarking = fetcher.state !== 'idle'
	const isRead = item.read || isMarking
	const href = resolveNotificationHref(item)
	const actionLabel =
		href === null ? null : i18n._(NOTIFICATION_ACTION_LABELS[classifyNotificationTarget(href)])

	function markReadOnJump() {
		if (isRead) return
		void fetch('/api/forum/ext/forum-notifications/mark-read', {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify({ id: item.id }),
			keepalive: true,
		}).catch(() => {})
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
					<fetcher.Form method="post">
						<input type="hidden" name="intent" value="mark-read" />
						<input type="hidden" name="id" value={item.id} />
						<Button tone="ghost" size="sm" type="submit" isPending={isMarking}>
							<Trans>标为已读</Trans>
						</Button>
					</fetcher.Form>
				)}
			</div>
		</li>
	)
}

import { localizedCategory, type MetaDto, type ViewerCategoryDto } from '@pluxum/domain'
import { useLingui } from '@lingui/react/macro'
import {
	Bell,
	Blocks,
	Check,
	Hash,
	LayoutGrid,
	Menu,
	MessageCircle,
	NotebookPen,
	PenLine,
	Settings,
	ShieldCheck,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLocation, useParams, useRouteLoaderData } from 'react-router'

import { isHomePath } from '../../lib/home'
import { isMarketPath } from '../../lib/market'
import { MESSAGES_EXT_ID, useUnreadMessages } from '../../lib/messages'
import { siteOf } from '../../lib/site'
import { STREAM_LABEL } from '../../lib/stream'
import type { loader as rootLoader } from '../../root'
import type { loader as forumStageLoader } from '../../routes/forum-stage'
import { CategoryBadgeSlots } from '../../slots/slots'
import { StageLink } from '../stage/stage'
import { BottomSheet, ButtonLink, IconButton, HeadingCount } from '@pluxum/ui'
import { isExtensionRunning } from '../../lib/extensions'

function navRowClass(active: boolean): string {
	return `flex min-h-11 items-center gap-2.5 border-l-2 px-4 py-2 text-ui transition-colors ${
		active
			? 'border-l-accent bg-selected text-ink-strong font-bold'
			: 'text-ink hover:bg-hover hover:text-ink-strong border-l-transparent'
	}`
}

/** Mobile navigation drawer button & bottom sheet mirroring the desktop rail destinations. */
export function MobileNavButton({ meta }: { meta: MetaDto | null }) {
	const { t, i18n } = useLingui()
	const location = useLocation()
	const params = useParams()
	const root = useRouteLoaderData<typeof rootLoader>('root')
	const stageData = useRouteLoaderData<typeof forumStageLoader>('routes/forum-stage')
	const categories: readonly ViewerCategoryDto[] = stageData?.categories ?? []
	const [open, setOpen] = useState(false)

	const locKey = `${location.pathname}${location.search}`
	const [trackedLoc, setTrackedLoc] = useState(locKey)
	if (trackedLoc !== locKey) {
		setTrackedLoc(locKey)
		if (open) setOpen(false)
	}

	useEffect(() => {
		if (!open) return undefined
		const mql = window.matchMedia('(min-width: 1024px)')
		const onChange = (event: MediaQueryListEvent) => {
			if (event.matches) setOpen(false)
		}
		mql.addEventListener('change', onChange)
		return () => mql.removeEventListener('change', onChange)
	}, [open])

	const effectiveMeta = meta ?? root?.meta ?? null
	const siteName = siteOf({ meta: effectiveMeta }).name
	const signedIn = effectiveMeta?.viewer.user != null
	const writableBoards = categories.filter((category) => category.can.createThread)
	const defaultBoard =
		writableBoards.find((category) => category.slug === params.slug) ?? writableBoards[0]

	const stream = effectiveMeta?.stream ?? null
	const notificationsOn = signedIn && isExtensionRunning(effectiveMeta, 'forum-notifications')
	const messagesOn = signedIn && isExtensionRunning(effectiveMeta, MESSAGES_EXT_ID)
	const moderationOpen =
		location.pathname === '/moderation' || location.pathname.startsWith('/moderation/')
	const moderationOn =
		effectiveMeta !== null &&
		effectiveMeta.viewer.permissions.includes('moderation.reports') &&
		isExtensionRunning(effectiveMeta, 'forum-moderation')
	const onMarket = isMarketPath(location.pathname)
	const adminOn = effectiveMeta?.viewer.permissions.includes('admin.access') === true
	const unreadMessages = useUnreadMessages(messagesOn)
	const unreadNotifications = root?.unreadNotifications ?? 0
	const pendingReports = root?.pendingReports ?? 0
	const categoryCount = categories.length

	return (
		<>
			<IconButton
				label={t`导航菜单`}
				tone="ghost"
				className="mr-1 shrink-0 lg:hidden"
				onPress={() => setOpen(true)}
			>
				<Menu aria-hidden />
			</IconButton>

			<BottomSheet
				isOpen={open}
				onOpenChange={setOpen}
				title={siteName}
				bodyClassName="min-h-0 flex-1 overflow-y-auto py-2"
			>
				{(close) => (
					<nav aria-label={t`版块导航`} className="flex flex-col">
						{signedIn && defaultBoard !== undefined && (
							<div className="px-4 pt-1 pb-3">
								<ButtonLink
									to={`/c/${defaultBoard.slug}/new`}
									prefetch="intent"
									tone="primary"
									onClick={close}
									className="w-full"
								>
									<PenLine aria-hidden />
									<span>{t`发布新主题`}</span>
								</ButtonLink>
							</div>
						)}

						<ul className="divide-line-soft divide-y">
							<li>
								<StageLink
									to="/"
									prefetch="intent"
									onClick={close}
									aria-current={isHomePath(location.pathname) ? 'page' : undefined}
									className={navRowClass(isHomePath(location.pathname))}
								>
									<LayoutGrid
										aria-hidden
										size={16}
										className={
											isHomePath(location.pathname)
												? 'text-accent shrink-0'
												: 'text-ink-weak shrink-0'
										}
									/>
									<span className="min-w-0 flex-1 truncate">{t`概览`}</span>
								</StageLink>
							</li>
							{stream !== null && (
								<li>
									<StageLink
										to={`/c/${stream.slug}`}
										prefetch="intent"
										onClick={close}
										aria-current={params.slug === stream.slug ? 'page' : undefined}
										className={navRowClass(params.slug === stream.slug)}
									>
										<NotebookPen
											aria-hidden
											size={16}
											className={
												params.slug === stream.slug
													? 'text-accent shrink-0'
													: 'text-ink-weak shrink-0'
											}
										/>
										<span className="min-w-0 flex-1 truncate">{i18n._(STREAM_LABEL)}</span>
									</StageLink>
								</li>
							)}
							{root?.publicMarket === true && (
								<li>
									<StageLink
										to="/market"
										prefetch="intent"
										onClick={close}
										aria-current={onMarket ? 'page' : undefined}
										className={navRowClass(onMarket)}
									>
										<Blocks
											aria-hidden
											size={16}
											className={onMarket ? 'text-accent shrink-0' : 'text-ink-weak shrink-0'}
										/>
										<span className="min-w-0 flex-1 truncate">{t`模块`}</span>
									</StageLink>
								</li>
							)}
							{notificationsOn && (
								<li>
									<StageLink
										to="/notifications"
										prefetch="intent"
										onClick={close}
										aria-current={location.pathname === '/notifications' ? 'page' : undefined}
										className={navRowClass(location.pathname === '/notifications')}
									>
										<Bell
											aria-hidden
											size={16}
											className={
												location.pathname === '/notifications'
													? 'text-accent shrink-0'
													: 'text-ink-weak shrink-0'
											}
										/>
										<span className="min-w-0 flex-1 truncate">{t`通知`}</span>
										{unreadNotifications > 0 && (
											<span className="bg-accent text-page min-w-5 shrink-0 rounded-[2px] px-1.5 text-center text-micro leading-5 font-bold tabular-nums">
												{unreadNotifications > 99 ? '99+' : unreadNotifications}
											</span>
										)}
									</StageLink>
								</li>
							)}
							{messagesOn && (
								<li>
									<StageLink
										to="/messages"
										prefetch="intent"
										onClick={close}
										aria-current={location.pathname.startsWith('/messages') ? 'page' : undefined}
										className={navRowClass(location.pathname.startsWith('/messages'))}
									>
										<MessageCircle
											aria-hidden
											size={16}
											className={
												location.pathname.startsWith('/messages')
													? 'text-accent shrink-0'
													: 'text-ink-weak shrink-0'
											}
										/>
										<span className="min-w-0 flex-1 truncate">{t`私信`}</span>
										{unreadMessages > 0 && (
											<span className="bg-accent text-page min-w-5 shrink-0 rounded-[2px] px-1.5 text-center text-micro leading-5 font-bold tabular-nums">
												{unreadMessages > 99 ? '99+' : unreadMessages}
											</span>
										)}
									</StageLink>
								</li>
							)}
							{moderationOn && (
								<li>
									<StageLink
										to="/moderation"
										prefetch="intent"
										onClick={close}
										aria-current={moderationOpen ? 'page' : undefined}
										className={navRowClass(moderationOpen)}
									>
										<ShieldCheck
											aria-hidden
											size={16}
											className={moderationOpen ? 'text-accent shrink-0' : 'text-ink-weak shrink-0'}
										/>
										<span className="min-w-0 flex-1 truncate">{t`审核`}</span>
										{pendingReports > 0 && (
											<span className="bg-accent text-page min-w-5 shrink-0 rounded-[2px] px-1.5 text-center text-micro leading-5 font-bold tabular-nums">
												{pendingReports > 99 ? '99+' : pendingReports}
											</span>
										)}
									</StageLink>
								</li>
							)}
							{adminOn && (
								<li>
									<StageLink
										to="/admin"
										prefetch="intent"
										onClick={close}
										aria-current={location.pathname.startsWith('/admin') ? 'page' : undefined}
										className={navRowClass(location.pathname.startsWith('/admin'))}
									>
										<Settings
											aria-hidden
											size={16}
											className={
												location.pathname.startsWith('/admin')
													? 'text-accent shrink-0'
													: 'text-ink-weak shrink-0'
											}
										/>
										<span className="min-w-0 flex-1 truncate">{t`管理`}</span>
									</StageLink>
								</li>
							)}
						</ul>

						{categoryCount > 0 && (
							<>
								<div className="border-line-soft mt-3 border-t px-4 pt-3 pb-1.5">
									<span className="section-label">
										{t`版块`}
										<HeadingCount value={categoryCount} />
									</span>
								</div>
								<ul className="divide-line-soft divide-y">
									{categories.map((cat) => {
										const active = cat.slug === params.slug
										return (
											<li key={cat.id}>
												<StageLink
													to={`/c/${cat.slug}`}
													prefetch="intent"
													onClick={close}
													aria-current={active ? 'page' : undefined}
													className={navRowClass(active)}
												>
													<Hash
														aria-hidden
														size={15}
														className={active ? 'text-accent shrink-0' : 'text-ink-weak shrink-0'}
													/>
													<span className="min-w-0 flex-1 truncate">
														{localizedCategory(cat, i18n.locale).name}
													</span>
													<CategoryBadgeSlots categoryId={cat.id} />
													<span className="text-ink-weak shrink-0 text-meta tabular-nums">
														{cat.threadCount}
													</span>
													{active && (
														<Check aria-hidden size={14} className="text-accent shrink-0" />
													)}
												</StageLink>
											</li>
										)
									})}
								</ul>
							</>
						)}
					</nav>
				)}
			</BottomSheet>
		</>
	)
}

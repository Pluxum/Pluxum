import type { ViewerCategoryDto } from '@pluxum/domain'
import { useLingui } from '@lingui/react/macro'
import { useAppHotkeys } from '@tanstack/react-hotkeys'
import {
	Bell,
	Blocks,
	Keyboard,
	LayoutGrid,
	MessageCircle,
	NotebookPen,
	PanelLeftClose,
	PanelLeftOpen,
	PenLine,
	Plus,
	Settings,
	ShieldCheck,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigation, useRouteLoaderData } from 'react-router'

import { useFocusReading } from '../../../lib/focus'
import {
	RAIL_AUTO_MINI_QUERY,
	RAIL_AUTO_SIDEBAR_MINI_QUERY,
	useMediaQuery,
} from '../../../lib/media'
import { isHomePath } from '../../../lib/home'
import { isMarketPath } from '../../../lib/market'
import { MESSAGES_EXT_ID, useUnreadMessages } from '../../../lib/messages'
import { type RailMode, type RailPreference, railWidthClass } from '../../../lib/rail'
import { siteOf } from '../../../lib/site'
import { STREAM_LABEL } from '../../../lib/stream'
import type { loader as rootLoader } from '../../../root'
import { CategoryBadgeSlots } from '../../../slots/slots'
import { PaletteTrigger } from '../../palette/palette-trigger'
import { StageLink, useStage } from '../../stage/stage'
import { IconButton, HeadingCount } from '@pluxum/ui'
import { BrandMark } from '../logo-mark'
import { toggleRail } from '../rail-state'
import { sidePanelOf, useOpenSidePanel } from '../side-panel'
import { openSidePanel } from '../side-panel-state'
import { HotkeyKeys, openShortcutSheet } from '../shortcut-sheet'
import { SiteFooterCompact } from '../site-footer'
import { UserMenu } from '../user-menu'
import { RailHotTags } from './rail-hot-tags'
import { RAIL_LABEL, RailCategoryItem, RailNavItem, RailTooltip } from './rail-item'
import { isExtensionRunning } from '../../../lib/extensions'

const RICH_CATEGORY_THRESHOLD = 6

/**
 * The wide-screen left navigation rail: brand header, search & new-thread action, primary
 * destinations, adaptive category list, optional hot topics, shortcut trigger, account menu
 * and compact footer sharing one unified inset grid.
 */
export function ForumRail({
	categories,
	activeSlug,
	canManageCategories,
	pathname,
	root,
	mode,
	preference,
}: {
	categories: readonly ViewerCategoryDto[]
	activeSlug: string | undefined
	canManageCategories: boolean
	pathname: string
	root: ReturnType<typeof useRouteLoaderData<typeof rootLoader>>
	mode: RailMode
	preference: RailPreference
}) {
	const { t, i18n } = useLingui()
	const location = useLocation()
	const navigation = useNavigation()
	const hotkeys = useAppHotkeys()
	const stage = useStage()
	const focusReading = useFocusReading()
	const panel = useOpenSidePanel(pathname)
	const narrowListBeside = panel !== null || stage.aside || (stage.depth === 2 && !focusReading)
	const isAutoMini = useMediaQuery(RAIL_AUTO_MINI_QUERY)
	const isAutoSidebarMini = useMediaQuery(RAIL_AUTO_SIDEBAR_MINI_QUERY)
	const visuallyCollapsed =
		mode === 'mini' ||
		(mode === 'auto' && isAutoMini) ||
		(mode === 'auto-sidebar' && isAutoSidebarMini)

	// Animate folding during explicit preference toggles (button or `\`) or same-route side-panel
	// toggles, never during route view transitions where CSS width transitions fight the VT snapshot.
	const panelOpen = panel !== null
	const [prevToggle, setPrevToggle] = useState({ preference, panelOpen, pathname })
	const [prefTransitioning, setPrefTransitioning] = useState(false)
	if (
		prevToggle.preference !== preference ||
		prevToggle.panelOpen !== panelOpen ||
		prevToggle.pathname !== pathname
	) {
		const animate =
			prevToggle.preference !== preference ||
			(prevToggle.pathname === pathname && prevToggle.panelOpen !== panelOpen)
		setPrevToggle({ preference, panelOpen, pathname })
		if (animate) setPrefTransitioning(true)
	}
	useEffect(() => {
		if (!prefTransitioning) return undefined
		const timer = window.setTimeout(() => setPrefTransitioning(false), 320)
		return () => window.clearTimeout(timer)
	}, [prefTransitioning])
	const settled = prefTransitioning

	const pendingPathname = navigation.location?.pathname
	const pendingCategoryMatch =
		pendingPathname === undefined ? null : /^\/c\/([^/]+)/.exec(pendingPathname)
	let pendingSlug: string | undefined
	if (pendingCategoryMatch !== null) {
		try {
			pendingSlug = decodeURIComponent(pendingCategoryMatch[1])
		} catch {
			pendingSlug = pendingCategoryMatch[1]
		}
	}

	const tagMatch = /^\/tags\/([^/]+)/.exec(pathname)
	let activeTagName: string | undefined
	if (tagMatch !== null) {
		try {
			activeTagName = decodeURIComponent(tagMatch[1])
		} catch {
			activeTagName = tagMatch[1]
		}
	}

	const meta = root?.meta
	const siteName = siteOf(root).name
	const signedIn = meta?.viewer.user != null
	const writableBoards = categories.filter((category) => category.can.createThread)
	const defaultBoard =
		writableBoards.find((category) => category.slug === activeSlug) ?? writableBoards[0]

	// Staff reach the moderation page from the frame too, not only from the account menu.
	const moderationOn =
		meta != null &&
		meta.viewer.permissions.includes('moderation.reports') &&
		isExtensionRunning(meta, 'forum-moderation')
	const adminOn = meta?.viewer.permissions.includes('admin.access') === true
	const stream = meta?.stream ?? null
	const notificationsOn = signedIn && isExtensionRunning(meta, 'forum-notifications')
	const messagesOn = signedIn && isExtensionRunning(meta, MESSAGES_EXT_ID)
	const unreadMessages = useUnreadMessages(messagesOn)
	const tagsOn = isExtensionRunning(meta, 'forum-tags')
	const richCategories = categories.length <= RICH_CATEGORY_THRESHOLD

	return (
		<aside
			aria-label={t`版块导航`}
			data-rail={mode}
			className={`${railWidthClass(mode)} border-line-soft bg-sunken flex min-h-0 shrink-0 flex-col overflow-x-hidden border-r [view-transition-name:stage-nav] max-lg:hidden ${
				settled ? 'transition-[width] duration-300 ease-[var(--stage-ease)]' : ''
			}`}
		>
			{/* Wide screens have no top bar: the frame's way home, its search and the account live
			    in this column, top and bottom, and every pane opens with a head of its own. */}
			<div className="group/head relative flex h-[var(--h-pane-bar)] shrink-0 items-center px-3">
				<Link
					to="/"
					viewTransition
					aria-label={t`${siteName} 首页`}
					className={`text-ink-strong flex min-w-0 items-center gap-2 rounded-[2px] px-1.5 py-1 font-bold transition-opacity ${
						preference === 'mini'
							? 'group-hover/head:opacity-0 group-has-[:focus-visible]/head:opacity-0'
							: ''
					}`}
				>
					<BrandMark className="size-7 shrink-0" />
					<span className={`text-heading truncate ${RAIL_LABEL}`}>{siteName}</span>
				</Link>
				{preference === 'mini' ? (
					// Folded: the logo turns into the way to open the rail on hover, as in most editors.
					<IconButton
						label={t`展开侧栏（\\）`}
						key="expand"
						className="absolute top-1/2 left-4 -translate-y-1/2 opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100"
						onPress={() => toggleRail(preference)}
					>
						<PanelLeftOpen aria-hidden />
					</IconButton>
				) : (
					<div
						inert={visuallyCollapsed}
						className={`absolute top-1/2 right-3 -translate-y-1/2 shrink-0 ${RAIL_LABEL}`}
					>
						<IconButton
							key="collapse"
							label={t`收起侧栏（\\）`}
							className="text-ink-weak"
							onPress={() => toggleRail(preference)}
						>
							<PanelLeftClose aria-hidden />
						</IconButton>
					</div>
				)}
			</div>

			<div className="shrink-0 space-y-1.5 px-3 pt-0.5 pb-3">
				<PaletteTrigger variant="rail" collapsed={visuallyCollapsed} />
				{signedIn && defaultBoard !== undefined && (
					<RailTooltip
						enabled={visuallyCollapsed}
						label={t`发布新主题`}
						hotkey={hotkeys['thread.new'].hotkey}
					>
						<StageLink
							to={`/c/${defaultBoard.slug}/new`}
							prefetch="intent"
							aria-label={visuallyCollapsed ? t`发布新主题` : undefined}
							className="border-accent/35 bg-selected/70 text-ink-strong hover:border-accent/60 hover:bg-selected flex h-control w-full items-center gap-2 overflow-hidden rounded-[2px] border pr-2 pl-[9px] text-ui font-bold whitespace-nowrap transition-[border-color,background-color,color,scale] duration-150 active:scale-[0.98]"
						>
							<span className="flex size-5 shrink-0 items-center justify-center">
								<PenLine aria-hidden size={15} className="text-accent" />
							</span>
							<span className={`min-w-0 flex-1 truncate ${RAIL_LABEL}`}>{t`发布新主题`}</span>
							<span className={`flex shrink-0 ${RAIL_LABEL}`}>
								<HotkeyKeys hotkey={hotkeys['thread.new'].hotkey} />
							</span>
						</StageLink>
					</RailTooltip>
				)}
			</div>

			{/* Scroll the primary links together with categories and hot tags so short viewports never
			    crush the category list to zero height. */}
			<div className="rail-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-3">
				<ul className="space-y-0.5 pb-3">
					<RailNavItem
						to="/"
						icon={LayoutGrid}
						label={t`概览`}
						active={isHomePath(pathname)}
						pending={isHomePath(pendingPathname)}
						hotkey={hotkeys['go.home'].hotkey}
						collapsed={visuallyCollapsed}
					/>
					{/* The stream is no category among the others: its notes are a destination of their own. */}
					{stream !== null && (
						<RailNavItem
							to={`/c/${stream.slug}`}
							icon={NotebookPen}
							label={i18n._(STREAM_LABEL)}
							active={activeSlug === stream.slug}
							pending={pendingSlug === stream.slug}
							trailing={<CategoryBadgeSlots categoryId={stream.id} />}
							collapsed={visuallyCollapsed}
						/>
					)}
					{root?.publicMarket === true && (
						<RailNavItem
							to="/market"
							icon={Blocks}
							label={t`插件市场`}
							active={isMarketPath(pathname)}
							pending={isMarketPath(pendingPathname)}
							collapsed={visuallyCollapsed}
						/>
					)}
					{notificationsOn && (
						<RailNavItem
							to="/notifications"
							icon={Bell}
							label={t`通知`}
							active={pathname === '/notifications'}
							panel={
								pathname === '/notifications' || sidePanelOf(meta, '/notifications') === null
									? undefined
									: {
											open: panel?.path === '/notifications',
											toggle: () => openSidePanel(panel === null ? '/notifications' : null),
										}
							}
							pending={pendingPathname === '/notifications'}
							badge={root?.unreadNotifications}
							hotkey={hotkeys['go.notifications'].hotkey}
							collapsed={visuallyCollapsed}
							className="mt-2.5"
						/>
					)}
					{messagesOn && (
						<RailNavItem
							to="/messages"
							icon={MessageCircle}
							label={t`私信`}
							active={pathname.startsWith('/messages')}
							pending={pendingPathname !== undefined && pendingPathname.startsWith('/messages')}
							badge={unreadMessages}
							hotkey={hotkeys['go.messages'].hotkey}
							collapsed={visuallyCollapsed}
							className={!notificationsOn ? 'mt-2.5' : undefined}
						/>
					)}
					{moderationOn && (
						<RailNavItem
							to="/moderation"
							icon={ShieldCheck}
							label={t`审核`}
							active={pathname === '/moderation' || pathname.startsWith('/moderation/')}
							pending={pendingPathname === '/moderation'}
							badge={root?.pendingReports}
							badgeNoun={t`待处理`}
							collapsed={visuallyCollapsed}
							className={!notificationsOn && !messagesOn ? 'mt-2.5' : undefined}
						/>
					)}
					{adminOn && (
						<RailNavItem
							to="/admin"
							icon={Settings}
							label={t`管理`}
							active={pathname === '/admin' || pathname.startsWith('/admin/')}
							pending={pendingPathname?.startsWith('/admin') === true}
							collapsed={visuallyCollapsed}
							className={!notificationsOn && !messagesOn && !moderationOn ? 'mt-2.5' : undefined}
						/>
					)}
				</ul>

				<div className="border-line-soft border-t" />

				{/* Folding closes this head to nothing, so the categories glide up instead of jumping. */}
				<div
					inert={visuallyCollapsed}
					className={`flex h-9 items-center justify-between gap-2 overflow-hidden pt-3 pb-1 whitespace-nowrap rail-mini:h-0 rail-mini:py-0 rail-mini:opacity-0 ${
						settled
							? 'transition-[height,opacity,padding] duration-300 ease-[var(--stage-ease)]'
							: ''
					}`}
				>
					<span className="text-ink-weak/75 pl-2.5 text-meta font-bold tracking-[0.08em] uppercase">
						{t`版块`}
						<HeadingCount value={categories.length} />
					</span>
					{canManageCategories && (
						<StageLink
							to="/?new=1"
							aria-label={t`新建版块`}
							title={t`新建版块`}
							tabIndex={visuallyCollapsed ? -1 : undefined}
							className="text-ink-weak hover:bg-hover hover:text-ink-strong mr-0.5 inline-flex size-6 items-center justify-center rounded-[2px]"
						>
							<Plus aria-hidden size={14} />
						</StageLink>
					)}
				</div>

				<ul className={`pt-0.5 ${richCategories ? 'space-y-1.5' : 'space-y-1'}`}>
					{categories.length === 0 ? (
						<li className={`text-ink-weak py-4 pl-2.5 text-meta ${RAIL_LABEL}`}>{t`暂无版块`}</li>
					) : (
						categories.map((cat) => (
							<RailCategoryItem
								key={cat.id}
								category={cat}
								active={cat.slug === activeSlug}
								pending={pendingSlug === cat.slug}
								collapsed={visuallyCollapsed}
								rich={richCategories}
							/>
						))
					)}
				</ul>
				<RailHotTags enabled={tagsOn} activeTagName={activeTagName} settled={settled} />
			</div>

			<div className="shrink-0 px-3 pb-2">
				<RailTooltip
					enabled={visuallyCollapsed}
					label={t`快捷键`}
					hotkey={hotkeys['help.open'].hotkey}
				>
					<button
						type="button"
						onClick={openShortcutSheet}
						aria-label={visuallyCollapsed ? t`快捷键` : undefined}
						className="text-ink-weak hover:bg-hover hover:text-ink-strong active:bg-pressed flex h-9 w-full cursor-pointer items-center gap-2 overflow-hidden rounded-[2px] pr-2 pl-2.5 text-meta whitespace-nowrap transition-colors"
					>
						<span className="flex size-5 shrink-0 items-center justify-center">
							<Keyboard aria-hidden size={15} />
						</span>
						<span className={`min-w-0 flex-1 truncate text-left ${RAIL_LABEL}`}>{t`快捷键`}</span>
						<span className={`flex shrink-0 ${RAIL_LABEL}`}>
							<HotkeyKeys hotkey={hotkeys['help.open'].hotkey} />
						</span>
					</button>
				</RailTooltip>
			</div>

			{/* The account first, the fine print last: the row people use sits above the one they don't. */}
			<div className="border-line-soft shrink-0 border-t">
				<UserMenu
					meta={root?.meta ?? null}
					here={`${pathname}${location.search}`}
					variant="rail"
					collapsed={visuallyCollapsed}
					compact={narrowListBeside}
				/>
			</div>
			<div
				inert={visuallyCollapsed}
				className={`grid shrink-0 grid-rows-[1fr] opacity-100 rail-mini:pointer-events-none rail-mini:grid-rows-[0fr] rail-mini:opacity-0 ${
					settled
						? 'transition-[grid-template-rows,opacity] duration-300 ease-[var(--stage-ease)]'
						: ''
				}`}
			>
				<div className="min-h-0 overflow-hidden">
					<SiteFooterCompact />
				</div>
			</div>
		</aside>
	)
}

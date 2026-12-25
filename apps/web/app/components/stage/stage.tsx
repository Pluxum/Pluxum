import { type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
	NavigationType,
	Outlet,
	useLocation,
	useMatches,
	useNavigation,
	useNavigationType,
	useParams,
} from 'react-router'

import { useHotkey } from '@tanstack/react-hotkeys'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'

import { toggleFocusReading, useFocusReading } from '../../lib/focus'
import { recordTrail } from '../../lib/history-trail'
import { appHotkeys } from '../../lib/hotkeys'
import { useHydrated } from '../../lib/hydration'
import { useSideFold } from '../../lib/side-fold'
import { jumpPaneTo, usePaneScroll, useRevealCurrent, useSmoothScroll } from './smooth-scroll'
import { IconButton, PaneHeadTools } from '@pluxum/ui'
import type { SidePanesProps } from '@pluxum/sdk/web'
import { pageKeyOf } from '../../lib/revalidate'

import { useSidePanelPath } from '../shell/side-panel-state'
import {
	motionDepth,
	onlyTabChanged,
	type ResolvedStage,
	resolveStage,
	stageDetailHref,
	stageMotion,
	pageMotion,
	type StageMotion,
} from '../../lib/stage'

/** The stage of the current location, derived from the matched routes' `handle.stage`. */
export function useStage(): ResolvedStage {
	const matches = useMatches()
	const { pathname, search } = useLocation()
	return useMemo(
		() => resolveStage(matches, new URL(`${pathname}${search}`, 'http://stage.local')),
		[matches, pathname, search],
	)
}

/**
 * The thread open beside the list, as the list should show it: while a move to another thread of
 * the same list is under way that one already counts, so a J/K or a click lights the row at once
 * and the detail follows when its data arrives.
 */
export function useOpenThreadRef(): string | undefined {
	const params = useParams()
	const pending = useNavigation().location?.pathname
	const next = pending === undefined ? null : /\/t\/([^/]+)\/?$/.exec(pending)
	return next?.[1] ?? params.id
}

/** The current stage and a link that opens a thread beside the current list. */
export function useStageLinks() {
	const stage = useStage()
	const detail = useCallback(
		(threadRef: string, postRef?: string | number) => stageDetailHref(stage, threadRef, postRef),
		[stage],
	)
	return { stage, detail }
}

export { StageLink, useStageNavigate } from '@pluxum/ui'

/**
 * A pane's head is a layer of its own in a view transition (see `data-head-pane` in app.css), and
 * there nothing clips its band, which reaches past the pane on both sides. This tells the layer
 * where the pane ends.
 */
function fitPaneHeads(root: HTMLElement) {
	for (const name of ['main', 'side', 'nested']) {
		root.style.removeProperty(`--${name}-head-clip`)
	}
	if (!window.matchMedia('(min-width: 1024px)').matches) return
	for (const pane of document.querySelectorAll<HTMLElement>('[data-head-pane]')) {
		const name = pane.dataset.headPane
		if (name === undefined || name === '' || name === 'none') continue
		const head = [...pane.querySelectorAll<HTMLElement>('.lg\\:pane-bar, .lg\\:pane-head')].find(
			(bar) => bar.closest('[data-head-pane]') === pane,
		)
		if (head === undefined) continue
		const box = head.getBoundingClientRect()
		const left = pane.getBoundingClientRect().left + pane.clientLeft
		root.style.setProperty(
			`--${name}-head-clip`,
			`inset(0 ${box.right - left - pane.clientWidth}px 0 ${left - box.left}px)`,
		)
	}
}

/**
 * Publishes how the stage is moving on `<html data-stage-motion>` (push / pop / detail / list).
 * React Router commits the new route inside the view transition's update callback, and layout
 * effects run in that commit, so the attribute is in place before the transition's animations
 * are created. It covers back / forward navigations too, whose direction is only known here.
 */
export function StageMotionSync() {
	const stage = useStage()
	const location = useLocation()
	const { pathname, search } = location
	const pushed = useNavigationType() === NavigationType.Push
	useLayoutEffect(() => {
		recordTrail(location, stage.depth, pushed)
	}, [location, stage.depth, pushed])
	const previous = useRef<{ stage: ResolvedStage; pathname: string; search: string } | null>(null)
	useLayoutEffect(() => {
		const from = previous.current
		previous.current = { stage, pathname, search }
		let motion: StageMotion = from === null ? 'none' : stageMotion(from.stage, stage)
		// Another standalone page (the overview, notifications, moderation) takes the same pane.
		if (motion === 'none' && from !== null && stage.depth === 0) {
			if (from.stage.pageDetail && stage.pageDetail) {
				motion = from.pathname !== pathname ? 'detail' : 'none'
			} else if (from.pathname === pathname && from.search !== search && pathname === '/') {
				motion = 'tab'
			} else {
				motion = pageMotion(from.pathname, pathname)
			}
		} else if (
			motion === 'none' &&
			from !== null &&
			stage.depth === 1 &&
			from.pathname === pathname &&
			from.search !== search
		) {
			// Sub-tabs on the same list (e.g. profile settings `?section=...`) reuse tab motion
			// without adding `section` to `listKey` (which would refetch the profile loader).
			motion = 'tab'
		}
		const root = document.documentElement
		fitPaneHeads(root)
		root.dataset.stageMotion = motion
		root.dataset.stageDepth = String(motionDepth(stage))
		if (from !== null) root.dataset.stageFrom = String(motionDepth(from.stage))
	}, [stage, pathname, search])
	return null
}

// Every pane opens with its head (`pane-bar`, wide screens), so panes have no top padding there.
// Inner wrappers clip sideways (`lg:overflow-x-clip`) so `pane-bar::before` spans the pane's full
// width without creating hidden horizontal scroll overflow on the scroll container.
const LIST_WIDE =
	'min-w-0 flex-1 px-4 py-5 [view-transition-name:stage-list] lg:overflow-x-hidden lg:overflow-y-auto lg:px-0 lg:pt-0 lg:pb-7'
const LIST_NARROW =
	'bg-page shrink-0 pb-5 max-lg:hidden lg:overflow-x-hidden lg:overflow-y-auto lg:group-data-[side-panel]/stage:hidden'
const LIST_NARROW_VT = '[view-transition-name:stage-list-side]'
/** The width of the second column, the same whatever fills it: threads, a page's list or sections, a side panel. */
export const SIDE_WIDTH = 'lg:w-[280px] xl:w-[320px] 2xl:w-[380px]'
/** The narrow list, open and folded away (focus reading). Its edge is an element of its own beside
    it, 1px wide, so the line stays while another list comes in. */
const LIST_NARROW_OPEN = 'w-[279px] xl:w-[319px] 2xl:w-[379px]'
const LIST_NARROW_FOLDED = 'w-0 opacity-0'
/**
 * The narrow list's content keeps (about) its open width while the pane folds, so it is clipped
 * rather than rewrapped line by line. 16px less than the room inside, for a classic scrollbar.
 */
const LIST_NARROW_CONTENT = 'min-w-[231px] xl:min-w-[271px] 2xl:min-w-[331px]'
/** The same for a page's own column, which a phone shows at full width. */
export const SIDE_CONTENT = 'lg:min-w-[231px] xl:min-w-[271px] 2xl:min-w-[331px]'
/** A page's own column folded away, and folded to its icons. A phone never folds it. */
const SIDE_GONE = 'lg:invisible lg:w-0 lg:border-transparent lg:px-0 lg:opacity-0'
const SIDE_ICONS = 'lg:w-14'
/** Beside a page with a column of its own: icons only until there is room for both. */
const SIDE_AUTO_ICONS = 'lg:max-xl:w-14 xl:w-[320px] 2xl:w-[380px]'
/** Folding and unfolding animate the width, as the category column does. */
export const FOLD_MOTION =
	'transition-[width,padding,opacity,border-color,visibility] duration-300 ease-[var(--stage-ease)]'
const DETAIL =
	'bg-page min-w-0 flex-1 px-4 py-5 [view-transition-name:stage-detail] max-lg:min-h-[calc(100dvh-var(--h-bar))] lg:overflow-x-hidden lg:overflow-y-auto lg:px-0 lg:pt-0 lg:pb-7'

/**
 * Folds the list beside a detail away (focus reading) — it sits in the list's own head, next to
 * what it folds. The `[` shortcut does the same.
 */
export function FoldListButton() {
	const { t } = useLingui()
	const focus = useFocusReading()
	return (
		<IconButton label={t`收起主题列表（[）`} aria-expanded={!focus} onPress={toggleFocusReading}>
			<PanelLeftClose aria-hidden />
		</IconButton>
	)
}

/** What a folded column leaves where it was: its name, and the way to open it again. */
function FoldStrip({
	folded,
	label,
	short,
	expand,
	motion,
	onExpand,
}: {
	folded: boolean
	label: string
	short?: string
	/** Names the button. */
	expand: string
	motion: string
	onExpand: () => void
}) {
	return (
		// Always there, at no width until the column folds, so it can grow in.
		<div
			inert={!folded}
			data-fold-strip
			className={`border-line-soft bg-page flex shrink-0 flex-col items-center overflow-hidden border-r max-lg:hidden lg:group-data-[side-panel]/stage:hidden ${motion} ${
				folded ? 'w-10' : 'w-0 border-transparent opacity-0'
			}`}
		>
			<div className="flex h-[var(--h-pane-bar)] shrink-0 items-center">
				<IconButton label={expand} aria-expanded={false} onPress={onExpand}>
					<PanelLeftOpen aria-hidden />
				</IconButton>
			</div>
			<span
				title={label}
				className="text-ink-weak mt-2 min-h-0 flex-1 overflow-hidden pb-4 text-meta tracking-widest text-ellipsis whitespace-nowrap [writing-mode:vertical-rl]"
			>
				{short ?? label}
			</span>
		</div>
	)
}

/** `[` folds the column nearest to the page's content, on screens wide enough to have one. */
function useFoldHotkey(toggle: () => void, enabled: boolean) {
	useHotkey(
		appHotkeys['view.focus'],
		() => {
			if (window.matchMedia('(min-width: 1024px)').matches) toggle()
		},
		{ enabled, conflictBehavior: 'allow' },
	)
}

/**
 * The list layer's panes: the list on its own at depth 1, and list + detail (the child route) at
 * depth 2. The list pane is the same element at both depths, so its scroll position survives
 * opening and closing details. Its two layouts carry different view-transition names: they are
 * too different to morph into each other, so one leaves while the other comes in. `children` renders the list and learns whether a detail is open.
 */
export function StageSplit({
	label,
	short,
	children,
}: {
	/** Names the list pane for assistive technology. */
	label: string
	/** What the folded list's strip reads: a word or a name, not a sentence. Defaults to `label`. */
	short?: string
	children: (detailOpen: boolean) => React.ReactNode
}) {
	const { t } = useLingui()
	const stage = useStage()
	const location = useLocation()
	const detailOpen = stage.depth === 2
	const focus = useFocusReading() && detailOpen

	// Another list (path, filters or page) starts at the top or restores on browser back/forward.
	const listRef = useRef<HTMLElement>(null)
	usePaneScroll(listRef, stage.listKey, (pane, from) => {
		// Another tab of the same list keeps the place; it only comes up far enough for the tabs to
		// show, when the reader had scrolled past them.
		const tabs = pane.querySelector<HTMLElement>('[data-list-tabs]')
		if (onlyTabChanged(from, stage.listKey) && tabs !== null) {
			// The pane's sticky head covers its top.
			const head = pane.querySelector<HTMLElement>('.lg\\:pane-bar')?.offsetHeight ?? 0
			const top =
				tabs.getBoundingClientRect().top -
				pane.getBoundingClientRect().top +
				pane.scrollTop -
				head -
				16
			if (pane.scrollTop > top) jumpPaneTo(pane, Math.max(0, top))
			return
		}
		jumpPaneTo(pane, 0)
	})

	// Only as the page opens with a detail: a list that was there keeps its place.
	const [openedWithDetail] = useState(detailOpen)
	useRevealCurrent(
		listRef,
		openedWithDetail && detailOpen,
		'a[data-thread-link][aria-current="page"]',
	)

	// A new detail, or another page of it, starts at the top unless restoring or targeting a post.
	const detailPage = new URLSearchParams(location.search).get('page') ?? '1'
	const detailScrollKey = stage.detailKey === null ? null : `${stage.detailKey}?page=${detailPage}`
	const detailRef = useRef<HTMLDivElement>(null)
	useSmoothScroll(listRef)
	useSmoothScroll(detailRef, detailOpen)
	usePaneScroll(detailRef, detailScrollKey, (pane) => {
		if (!location.hash.startsWith('#post-')) jumpPaneTo(pane, 0)
	})

	// Folding animates only once the page has hydrated, so a list that arrives folded (or whose old
	// stored choice is carried into the cookie just after hydration) is simply folded.
	const settled = useHydrated()
	const motion = settled ? FOLD_MOTION : ''

	return (
		<div className="flex min-h-0 w-full flex-1 lg:overflow-hidden">
			{detailOpen && (
				<FoldStrip
					folded={focus}
					label={label}
					short={short}
					expand={t`展开主题列表（[）`}
					motion={motion}
					onExpand={toggleFocusReading}
				/>
			)}
			<section
				ref={listRef}
				aria-label={label}
				data-list-pane
				data-head-pane={!detailOpen ? 'main' : focus ? 'none' : 'side'}
				inert={focus}
				className={
					detailOpen
						? `${LIST_NARROW} ${focus ? '' : LIST_NARROW_VT} ${motion} ${focus ? LIST_NARROW_FOLDED : LIST_NARROW_OPEN}`
						: LIST_WIDE
				}
			>
				<div
					className={
						detailOpen
							? 'min-h-full lg:overflow-x-clip lg:px-4'
							: 'min-h-full lg:overflow-x-clip lg:px-10'
					}
				>
					<div
						className={
							detailOpen
								? `@container/threads ${LIST_NARROW_CONTENT}`
								: '@container/threads mx-auto max-w-[1040px]'
						}
					>
						{children(detailOpen)}
					</div>
				</div>
			</section>
			{detailOpen && !focus && (
				<div
					aria-hidden
					className="bg-line-soft w-px shrink-0 max-lg:hidden lg:group-data-[side-panel]/stage:hidden"
				/>
			)}
			{detailOpen && (
				<div
					ref={detailRef}
					data-focus={focus}
					data-head-pane="main"
					className={`group/detail ${DETAIL}`}
				>
					{/* Three surfaces: the pane is the page tone, the posts and the reply box are panels raised
					    on it, and the editor is a well sunk into its panel. */}
					<div className="min-h-full lg:overflow-x-clip lg:px-10">
						<Outlet />
					</div>
				</div>
			)}
		</div>
	)
}

/** A page that fills its pane grows with the window: reading width on laptops, more on big screens. */
const WIDE_PAGE = 'max-w-[1180px] 2xl:max-w-[1400px] min-[1920px]:max-w-[1600px]'

/** The width of a column of content in a page's pane. */
export const pageWidthClass = (wide: boolean) => (wide ? WIDE_PAGE : 'max-w-[1040px]')

/**
 * The panes of a page with a second column of its own (`aside` in its stage spec): the column (a
 * list, or the page's sections) and what is open beside it. Phones show one at a time: the column,
 * or the pane while `open`. The column stays mounted and keeps its scroll while the pane changes,
 * and makes room for a side panel while one is open. Without an `aside` the pane has the page.
 * A `nested` page draws a further column in the pane (`NestedPanes`); on laptops the first one then
 * folds to its icons. The visitor can fold any column: a menu (`icons`) to its icons, a list to a
 * strip with its name. The button for it sits in the column's head.
 */
export function SidePanes({
	label,
	aside,
	open,
	fill = false,
	full = false,
	icons: hasIcons = false,
	children,
}: SidePanesProps & {
	/** The column is a menu (`SideNav`) that can stand as a row of icons. */
	icons?: boolean
}) {
	const { t } = useLingui()
	const { wide, nested, pageDetail } = useStage()
	const panelOpen = useSidePanelPath() !== null
	const scrolls = !fill && !nested
	const { pathname, search } = useLocation()
	const asideRef = useRef<HTMLElement>(null)
	const mainRef = useRef<HTMLDivElement>(null)
	useSmoothScroll(asideRef, aside !== null)
	useRevealCurrent(asideRef, aside !== null)
	useSmoothScroll(mainRef, scrolls)
	usePaneScroll(mainRef, scrolls ? pageKeyOf(pathname, search) : null)

	const [folded, toggleFold] = useSideFold()
	useFoldHotkey(toggleFold, aside !== null && !nested && !panelOpen)
	const motion = useHydrated() ? FOLD_MOTION : ''
	const icons = hasIcons || nested
	const gone = folded && !icons
	const mainVt = nested
		? ''
		: aside !== null && !icons && pageDetail
			? '[view-transition-name:stage-detail]'
			: '[view-transition-name:stage-page]'
	const width = gone ? SIDE_GONE : folded ? SIDE_ICONS : nested ? SIDE_AUTO_ICONS : SIDE_WIDTH
	const Icon = folded ? PanelLeftOpen : PanelLeftClose
	// On a nested page `[` belongs to the further column.
	const name = folded
		? nested
			? t`展开侧栏`
			: t`展开侧栏（[）`
		: nested
			? t`收起侧栏`
			: t`收起侧栏（[）`
	return (
		<div className="flex min-h-0 w-full flex-1 lg:overflow-hidden">
			{aside !== null && !icons && (
				<FoldStrip
					folded={folded}
					label={label}
					expand={t`展开侧栏（[）`}
					motion={motion}
					onExpand={toggleFold}
				/>
			)}
			{aside !== null && (
				<section
					ref={asideRef}
					aria-label={label}
					data-side-pane
					data-head-pane={gone ? 'none' : 'side'}
					data-icons={icons ? (folded ? 'always' : nested ? 'auto' : undefined) : undefined}
					inert={gone}
					className={`border-line-soft bg-page min-w-0 max-lg:flex-1 max-lg:px-4 max-lg:py-5 lg:shrink-0 lg:overflow-x-hidden lg:overflow-y-auto lg:border-r lg:pb-5 lg:group-data-[side-panel]/stage:hidden side-icons:[&_header]:justify-center side-icons:[&_header>:first-child]:sr-only ${gone ? '' : '[view-transition-name:stage-side]'} ${motion} ${width} ${open ? 'max-lg:hidden' : ''}`}
				>
					<div className="min-h-full lg:overflow-x-clip lg:px-4">
						<PaneHeadTools
							value={
								<span className={nested && !folded ? 'contents lg:max-xl:hidden' : 'contents'}>
									<IconButton label={name} aria-expanded={!folded} onPress={toggleFold}>
										<Icon aria-hidden />
									</IconButton>
								</span>
							}
						>
							{icons ? aside : <div className={SIDE_CONTENT}>{aside}</div>}
						</PaneHeadTools>
					</div>
				</section>
			)}
			<div
				ref={mainRef}
				data-page-pane
				data-head-pane={nested ? undefined : 'main'}
				className={`min-w-0 flex-1 ${mainVt} ${
					fill
						? 'flex flex-col max-lg:h-[calc(100dvh-var(--h-bar))] lg:min-h-0'
						: nested
							? 'px-4 py-5 lg:flex lg:min-h-0 lg:flex-col lg:p-0'
							: 'px-4 py-5 lg:overflow-x-hidden lg:overflow-y-auto lg:px-0 lg:pt-0 lg:pb-8'
				} ${aside !== null && !open ? 'max-lg:hidden' : ''}`}
			>
				{!scrolls ? (
					children
				) : (
					<div className="min-h-full lg:overflow-x-clip lg:px-10">
						<div className={full ? 'w-full' : `mx-auto w-full ${pageWidthClass(wide)}`}>
							{children}
						</div>
					</div>
				)}
			</div>
		</div>
	)
}

/**
 * The panes inside a `nested` page: a further column (the plugins) and what is open of it. It folds
 * like any other column. A phone puts the column under the page, and shows the page alone while
 * something is `open`. The page scrolls the panes itself, through the refs.
 */
export function NestedPanes({
	label,
	aside,
	open,
	asideRef,
	mainRef,
	children,
}: {
	label: string
	aside: React.ReactNode
	open: boolean
	asideRef: RefObject<HTMLElement | null>
	mainRef: RefObject<HTMLDivElement | null>
	children: React.ReactNode
}) {
	const { t } = useLingui()
	const { pageDetail } = useStage()
	const panelOpen = useSidePanelPath() !== null
	const [folded, toggleFold] = useSideFold(true)
	useFoldHotkey(toggleFold, !panelOpen)
	const motion = useHydrated() ? FOLD_MOTION : ''
	return (
		<div className="flex flex-col gap-4 lg:min-h-0 lg:flex-1 lg:flex-row lg:gap-0">
			<FoldStrip
				folded={folded}
				label={label}
				expand={t`展开侧栏（[）`}
				motion={motion}
				onExpand={toggleFold}
			/>
			<section
				ref={asideRef}
				aria-label={label}
				data-nested-pane
				data-head-pane={folded ? 'none' : 'nested'}
				inert={folded}
				className={`border-line-soft bg-page max-lg:order-2 lg:shrink-0 lg:overflow-x-hidden lg:overflow-y-auto lg:border-r lg:pb-5 ${motion} ${folded ? SIDE_GONE : `lg:[view-transition-name:stage-nested] ${SIDE_WIDTH}`} ${open ? 'max-lg:hidden' : ''}`}
			>
				<div className="min-h-full lg:overflow-x-clip lg:px-4">
					<PaneHeadTools
						value={
							<IconButton label={t`收起侧栏（[）`} aria-expanded={!folded} onPress={toggleFold}>
								<PanelLeftClose aria-hidden />
							</IconButton>
						}
					>
						<div className={SIDE_CONTENT}>{aside}</div>
					</PaneHeadTools>
				</div>
			</section>
			<div
				ref={mainRef}
				data-head-pane="main"
				className={`min-w-0 max-lg:order-1 lg:flex-1 lg:overflow-x-hidden lg:overflow-y-auto lg:pb-8 ${
					pageDetail ? '[view-transition-name:stage-detail]' : '[view-transition-name:stage-page]'
				}`}
			>
				<div className="min-h-full lg:overflow-x-clip lg:px-6 xl:px-10">
					<div className={`mx-auto w-full ${pageWidthClass(true)}`}>{children}</div>
				</div>
			</div>
		</div>
	)
}

/**
 * Space at the end of a mobile page for its fixed thumb-zone bar. Bars render it themselves, so
 * only pages that have a bar reserve the room.
 */
export function MobileBarSpacer() {
	return (
		<div
			aria-hidden
			className="h-[calc(var(--h-control)+2rem+env(safe-area-inset-bottom))] lg:hidden"
		/>
	)
}

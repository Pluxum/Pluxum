import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
	NavigationType,
	Outlet,
	useLocation,
	useMatches,
	useNavigation,
	useNavigationType,
	useParams,
} from 'react-router'

import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'

import { toggleFocusReading, useFocusReading } from '../../lib/focus'
import {
	jumpPaneTo,
	readPaneScroll,
	rememberPaneScroll,
	useRememberPaneScroll,
	useSmoothScroll,
} from './smooth-scroll'
import { IconButton } from '@pluxum/ui'

import {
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
 * Publishes how the stage is moving on `<html data-stage-motion>` (push / pop / detail / list).
 * React Router commits the new route inside the view transition's update callback, and layout
 * effects run in that commit, so the attribute is in place before the transition's animations
 * are created. It covers back / forward navigations too, whose direction is only known here.
 */
export function StageMotionSync() {
	const stage = useStage()
	const { pathname, search } = useLocation()
	const previous = useRef<{ stage: ResolvedStage; pathname: string; search: string } | null>(null)
	useLayoutEffect(() => {
		const from = previous.current
		previous.current = { stage, pathname, search }
		let motion: StageMotion = from === null ? 'none' : stageMotion(from.stage, stage)
		// Another standalone page (the overview, notifications, moderation) takes the same pane.
		if (motion === 'none' && from !== null && stage.depth === 0) {
			if (from.pathname === pathname && from.search !== search && pathname === '/') {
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
		root.dataset.stageMotion = motion
		root.dataset.stageDepth = String(stage.depth)
	}, [stage, pathname, search])
	return null
}

// Every pane opens with its head (`pane-bar`, wide screens), so panes have no top padding there.
// They clip sideways: the head's background and line reach past its column to the pane's edges.
const LIST_WIDE =
	'min-w-0 flex-1 px-4 py-5 [view-transition-name:stage-list] lg:overflow-x-hidden lg:overflow-y-auto lg:px-10 lg:pt-0 lg:pb-7'
const LIST_NARROW =
	'border-line-soft bg-page shrink-0 border-r pb-5 max-lg:hidden lg:overflow-x-hidden lg:overflow-y-auto'
const LIST_NARROW_VT = '[view-transition-name:stage-list-side]'
/** The narrow list's width, open and folded away (focus reading). */
const LIST_NARROW_OPEN = 'w-[280px] px-4 xl:w-[320px] 2xl:w-[380px]'
const LIST_NARROW_FOLDED = 'w-0 px-0 border-transparent opacity-0'
/**
 * The narrow list's content keeps (about) its open width while the pane folds, so it is clipped
 * rather than rewrapped line by line. 16px less than the room inside, for a classic scrollbar.
 */
const LIST_NARROW_CONTENT = 'min-w-[231px] xl:min-w-[271px] 2xl:min-w-[331px]'
/** Folding and unfolding animate the width, as the category column does. */
const FOLD_MOTION =
	'transition-[width,padding,opacity,border-color] duration-300 ease-[var(--stage-ease)]'
const DETAIL =
	'bg-page min-w-0 flex-1 px-4 py-5 [view-transition-name:stage-detail] lg:overflow-x-hidden lg:overflow-y-auto lg:px-10 lg:pt-0 lg:pb-7'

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
	const navType = useNavigationType()
	const detailOpen = stage.depth === 2
	const focus = useFocusReading() && detailOpen

	// Another list (path, filters or page) starts at the top or restores on browser back/forward.
	const listRef = useRef<HTMLElement>(null)
	useRememberPaneScroll(listRef, stage.listKey)
	const scrolledList = useRef(stage.listKey)
	useLayoutEffect(() => {
		const from = scrolledList.current
		if (from === stage.listKey) return
		scrolledList.current = stage.listKey
		const pane = listRef.current
		if (pane === null) return
		if (from !== null) rememberPaneScroll(from, pane.scrollTop)
		const cached =
			navType === NavigationType.Pop && stage.listKey !== null
				? readPaneScroll(stage.listKey)
				: undefined
		if (cached !== undefined) {
			jumpPaneTo(pane, cached)
			return
		}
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
	}, [stage.listKey, navType])

	// A new detail, or another page of it, starts at the top unless restoring or targeting a post.
	const detailPage = new URLSearchParams(location.search).get('page') ?? '1'
	const detailScrollKey = stage.detailKey === null ? null : `${stage.detailKey}?page=${detailPage}`
	const detailRef = useRef<HTMLDivElement>(null)
	useSmoothScroll(listRef)
	useSmoothScroll(detailRef, detailOpen)
	useRememberPaneScroll(detailRef, detailScrollKey)
	const scrolledDetail = useRef<string | null>(detailScrollKey)
	useLayoutEffect(() => {
		const from = scrolledDetail.current
		if (from === detailScrollKey) return
		scrolledDetail.current = detailScrollKey
		const pane = detailRef.current
		if (from !== null && pane !== null) {
			rememberPaneScroll(from, pane.scrollTop)
		}
		if (detailScrollKey === null || location.hash.startsWith('#post-') || pane === null) return
		const cached = navType === NavigationType.Pop ? readPaneScroll(detailScrollKey) : undefined
		jumpPaneTo(pane, cached ?? 0)
	}, [detailScrollKey, location.hash, navType])

	// Folding animates only once the page has painted, so a list that arrives folded (or whose old
	// stored choice is carried into the cookie just after hydration) is simply folded.
	const [settled, setSettled] = useState(false)
	useEffect(() => {
		let second = 0
		const first = requestAnimationFrame(() => {
			second = requestAnimationFrame(() => setSettled(true))
		})
		return () => {
			cancelAnimationFrame(first)
			cancelAnimationFrame(second)
		}
	}, [])
	const motion = settled ? FOLD_MOTION : ''

	return (
		<div className="flex min-h-0 w-full flex-1 lg:overflow-hidden">
			{/* The folded list leaves a strip where it was, with the way to open it again. It is there
			    whenever a detail is open, at no width until the list folds, so it can grow in. */}
			{detailOpen && (
				<div
					inert={!focus}
					className={`border-line-soft bg-page flex shrink-0 flex-col items-center overflow-hidden border-r max-lg:hidden ${motion} ${
						focus ? 'w-10' : 'w-0 border-transparent opacity-0'
					}`}
				>
					<div className="flex h-[var(--h-pane-bar)] shrink-0 items-center">
						<IconButton
							label={t`展开主题列表（[）`}
							aria-expanded={false}
							onPress={toggleFocusReading}
						>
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
			)}
			<section
				ref={listRef}
				aria-label={label}
				data-list-pane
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
							? `@container/threads ${LIST_NARROW_CONTENT}`
							: '@container/threads mx-auto max-w-[1040px]'
					}
				>
					{children(detailOpen)}
				</div>
			</section>
			{detailOpen && (
				<div ref={detailRef} data-focus={focus} className={`group/detail ${DETAIL}`}>
					{/* Three surfaces: the pane is the page tone, the posts and the reply box are panels raised
					    on it, and the editor is a well sunk into its panel. */}
					<Outlet />
				</div>
			)}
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

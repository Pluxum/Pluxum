import { PluginErrorBoundary, type WebPluginPanelProps } from '@pluxum/sdk/web'
import type { MetaDto } from '@pluxum/domain'
import {
	Suspense,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	type ComponentType,
} from 'react'
import { useNavigation, useRouteLoaderData } from 'react-router'
import { useHotkey } from '@tanstack/react-hotkeys'

import { appHotkeys } from '../../lib/hotkeys'
import { runningExtensionSet } from '../../lib/extensions'
import { resolvePluginPage } from '../../lib/plugin-pages'
import type { loader as rootLoader } from '../../root'
import { FOLD_MOTION, SIDE_CONTENT, SIDE_WIDTH, useStage } from '../stage/stage'
import { useSmoothScroll } from '../stage/smooth-scroll'
import { openSidePanel, useSidePanelPath } from './side-panel-state'

export type OpenSidePanel = Readonly<{
	path: string
	extId: string
	Panel: ComponentType<WebPluginPanelProps>
}>

/** The panel of the page at `path`, while the plugin that has it runs. */
export function sidePanelOf(meta: MetaDto | null | undefined, path: string): OpenSidePanel | null {
	if (meta?.viewer.user == null) return null
	const matched = resolvePluginPage(path, runningExtensionSet(meta))
	const panel = matched?.page.panel
	if (matched === null || typeof panel !== 'function') return null
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked function component
	return { path, extId: matched.pluginId, Panel: panel as ComponentType<WebPluginPanelProps> }
}

/** The panel to draw now. The page itself already shows what its panel would. */
export function useOpenSidePanel(pathname: string): OpenSidePanel | null {
	const path = useSidePanelPath()
	const meta = useRouteLoaderData<typeof rootLoader>('root')?.meta
	if (path === null || path === pathname) return null
	return sidePanelOf(meta, path)
}

/**
 * A panel is for a look aside: going to another page closes it, so it never covers that page's own
 * second column. What is opened from the list itself keeps it, for going through several entries.
 */
export function useSidePanelLifetime(pathname: string): void {
	const fromList = useRef(false)
	const shown = useRef(pathname)
	const { state } = useNavigation()
	const prevState = useRef(state)
	useEffect(() => {
		// The panel's list, or the same list on the page it belongs to.
		const note = ({ target }: MouseEvent) => {
			fromList.current =
				target instanceof Element &&
				target.closest(':is([data-side-panel-pane], [data-side-pane]) a[data-thread-link]') !== null
		}
		document.addEventListener('click', note, true)
		return () => document.removeEventListener('click', note, true)
	}, [])
	// Before the new page is painted (and before its view transition is captured).
	useLayoutEffect(() => {
		if (shown.current === pathname) {
			if (prevState.current !== 'idle' && state === 'idle') fromList.current = false
			prevState.current = state
			return
		}
		prevState.current = state
		shown.current = pathname
		if (!fromList.current) openSidePanel(null)
		fromList.current = false
	}, [pathname, state])
}

const close = () => openSidePanel(null)

function reducedMotion(): boolean {
	return (
		typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
	)
}

export type AnimatedSidePanel = Readonly<{
	/** Panel currently mounted (kept briefly while closing on the same route so exit animates). */
	rendered: OpenSidePanel | null
	/** True while the panel is open (not in its closing animation). */
	open: boolean
	/** True on the first frame of a width-expanding open so CSS transitions from 0 -> SIDE_WIDTH. */
	entering: boolean
	/** True when no underlying second column sits behind the panel, so width animates 0 <-> SIDE_WIDTH. */
	collapseWidth: boolean
	/** Called when the exit CSS transition or animation completes. */
	onExitEnd: () => void
}>

/**
 * Keeps the last open `SidePanel` mounted while its close animation plays on the same route, and
 * drops it immediately on route changes (which run their own view transitions) or reduced motion.
 */
export function useAnimatedSidePanel(
	panel: OpenSidePanel | null,
	pathname: string,
	hasAside: boolean,
): AnimatedSidePanel {
	const [rendered, setRendered] = useState<OpenSidePanel | null>(panel)
	const [entering, setEntering] = useState(false)
	const [collapseWidth, setCollapseWidth] = useState(!hasAside)
	const [lastPath, setLastPath] = useState(pathname)
	const closing = panel === null && rendered !== null

	if (lastPath !== pathname) {
		setLastPath(pathname)
		if (panel === null && rendered !== null) {
			setRendered(null)
			setEntering(false)
		}
	}

	if (panel !== null && panel.path !== rendered?.path) {
		const expand = !hasAside && !reducedMotion()
		setRendered(panel)
		setCollapseWidth(!hasAside)
		setEntering(expand)
	} else if (
		panel !== null &&
		rendered !== null &&
		(panel.extId !== rendered.extId || panel.Panel !== rendered.Panel)
	) {
		setRendered(panel)
	} else if (panel === null && rendered !== null && reducedMotion()) {
		setRendered(null)
		setEntering(false)
	}

	useEffect(() => {
		if (!entering) return undefined
		const frame = window.requestAnimationFrame(() => setEntering(false))
		return () => window.cancelAnimationFrame(frame)
	}, [entering])

	useEffect(() => {
		if (!closing) return undefined
		const timer = window.setTimeout(() => setRendered(null), collapseWidth ? 320 : 200)
		return () => window.clearTimeout(timer)
	}, [closing, collapseWidth])

	const onExitEnd = useCallback(() => {
		if (panel === null) setRendered(null)
	}, [panel])

	return {
		rendered: panel ?? rendered,
		open: panel !== null,
		entering: panel !== null && entering,
		collapseWidth: panel !== null ? !hasAside : collapseWidth,
		onExitEnd,
	}
}

/**
 * The open side panel, in the place of the page's own second column (which stays mounted, hidden,
 * and comes back when the panel closes). Escape closes it.
 */
export function SidePanel({
	panel,
	open = true,
	entering = false,
	collapseWidth = false,
	onExitEnd,
}: {
	panel: OpenSidePanel
	open?: boolean
	entering?: boolean
	collapseWidth?: boolean
	onExitEnd?: () => void
}) {
	const ref = useRef<HTMLElement>(null)
	const returnFocusTo = useRef<Element | null>(null)
	useSmoothScroll(ref, open)
	// Beside a thread the thread's own Escape closes the panel first (see routes/thread.tsx).
	const detail = useStage().detailKey
	const besideThread = detail !== null && !detail.endsWith('/new')
	useHotkey(appHotkeys['thread.close'], close, {
		enabled: open && !besideThread,
		ignoreInputs: true,
		conflictBehavior: 'allow',
	})
	// Opened from the navigation: the keyboard goes on inside it, and back to where it was after.
	useEffect(() => {
		if (!open) return undefined
		returnFocusTo.current = document.activeElement
		const element = ref.current
		element?.focus({ preventScroll: true })
		return () => {
			const from = returnFocusTo.current
			const lost =
				document.activeElement === document.body || element?.contains(document.activeElement)
			if (lost === true && from instanceof HTMLElement && from.isConnected) {
				from.focus({ preventScroll: true })
			}
		}
	}, [open])
	const { Panel } = panel
	const collapsed = collapseWidth && (entering || !open)
	const slideClose = !collapseWidth && !open
	const widthClass = collapseWidth
		? `${FOLD_MOTION} ${
				collapsed ? 'w-0 border-transparent opacity-0 invisible' : `${SIDE_WIDTH} opacity-100`
			}`
		: SIDE_WIDTH
	return (
		<section
			ref={ref}
			tabIndex={-1}
			inert={!open}
			data-side-panel-pane
			data-head-pane={open ? 'side' : 'none'}
			data-closing={slideClose ? '' : undefined}
			onTransitionEnd={(event) => {
				if (
					!open &&
					collapseWidth &&
					event.target === ref.current &&
					event.propertyName === 'width'
				) {
					onExitEnd?.()
				}
			}}
			onAnimationEnd={(event) => {
				if (slideClose && event.target === ref.current?.firstElementChild) {
					onExitEnd?.()
				}
			}}
			className={`${collapseWidth ? '' : 'side-panel '}border-line-soft bg-page shrink-0 border-r pb-5 outline-none [view-transition-name:stage-panel] max-lg:hidden lg:overflow-x-hidden lg:overflow-y-auto ${widthClass}`}
		>
			<div className="min-h-full px-4 lg:overflow-x-clip">
				<div className={SIDE_CONTENT}>
					<PluginErrorBoundary pluginId={panel.extId}>
						<Suspense fallback={null}>
							<Panel onClose={close} />
						</Suspense>
					</PluginErrorBoundary>
				</div>
			</div>
		</section>
	)
}

import { PluginErrorBoundary, type WebPluginPanelProps } from '@pluxum/sdk/web'
import type { MetaDto } from '@pluxum/domain'
import { Suspense, useEffect, useLayoutEffect, useRef, type ComponentType } from 'react'
import { useRouteLoaderData } from 'react-router'
import { useHotkey } from '@tanstack/react-hotkeys'

import { appHotkeys } from '../../lib/hotkeys'
import { runningExtensionSet } from '../../lib/extensions'
import { resolvePluginPage } from '../../lib/plugin-pages'
import type { loader as rootLoader } from '../../root'
import { SIDE_WIDTH, useStage } from '../stage/stage'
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
		if (shown.current === pathname) return
		shown.current = pathname
		if (!fromList.current) openSidePanel(null)
		fromList.current = false
	}, [pathname])
}

const close = () => openSidePanel(null)

/**
 * The open side panel, in the place of the page's own second column (which stays mounted, hidden,
 * and comes back when the panel closes). Escape closes it.
 */
export function SidePanel({ panel }: { panel: OpenSidePanel }) {
	const ref = useRef<HTMLElement>(null)
	useSmoothScroll(ref)
	// Beside a thread the thread's own Escape closes the panel first (see routes/thread.tsx).
	const detail = useStage().detailKey
	const besideThread = detail !== null && !detail.endsWith('/new')
	useHotkey(appHotkeys['thread.close'], close, {
		enabled: !besideThread,
		ignoreInputs: true,
		conflictBehavior: 'allow',
	})
	// Opened from the navigation: the keyboard goes on inside it, and back to where it was after.
	useEffect(() => {
		const from = document.activeElement
		const element = ref.current
		element?.focus({ preventScroll: true })
		return () => {
			const lost =
				document.activeElement === document.body || element?.contains(document.activeElement)
			if (lost === true && from instanceof HTMLElement && from.isConnected) {
				from.focus({ preventScroll: true })
			}
		}
	}, [])
	const { Panel } = panel
	return (
		<section
			ref={ref}
			tabIndex={-1}
			data-side-panel-pane
			className={`side-panel border-line-soft bg-page shrink-0 border-r px-4 pb-5 outline-none [view-transition-name:stage-panel] max-lg:hidden lg:overflow-x-hidden lg:overflow-y-auto ${SIDE_WIDTH}`}
		>
			<PluginErrorBoundary pluginId={panel.extId}>
				<Suspense fallback={null}>
					<Panel onClose={close} />
				</Suspense>
			</PluginErrorBoundary>
		</section>
	)
}

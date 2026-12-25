import { useRef } from 'react'
import { Outlet, useLocation, useParams, useRouteLoaderData } from 'react-router'

import type { Route } from './+types/forum-stage'
import { ForumRail } from '../components/shell/rail/rail'
import { useRailPreference } from '../components/shell/rail-state'
import { usePaneScroll, useSmoothScroll } from '../components/stage/smooth-scroll'
import { pageWidthClass, useStage } from '../components/stage/stage'
import {
	SidePanel,
	useAnimatedSidePanel,
	useOpenSidePanel,
	useSidePanelLifetime,
} from '../components/shell/side-panel'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { railMode } from '../lib/rail'
import { pageKeyOf, stageShouldRevalidate } from '../lib/revalidate'
import type { loader as rootLoader } from '../root'
import { useHasFilledSlot } from '../slots/slots'

/**
 * The stage frame around every list and detail route. It owns the category navigation: a column
 * beside every list or page that asks for it, the same from the home page to a detail, so moving
 * between them never moves it. Pages without the column (depth 0) render as they are.
 */
export async function loader({ request }: Route.LoaderArgs) {
	return { categories: orThrow(await forumApi.categories(request)).items }
}

export const shouldRevalidate = stageShouldRevalidate

export default function ForumStage({ loaderData }: Route.ComponentProps) {
	const { categories } = loaderData
	const stage = useStage()
	const params = useParams()
	const location = useLocation()
	const pathname = location.pathname
	const root = useRouteLoaderData<typeof rootLoader>('root')
	const canManageCategories = root?.meta?.viewer.can.manageCategories === true
	const preference = useRailPreference()
	const hasThreadSidebar = useHasFilledSlot('thread.sidebar')
	useSidePanelLifetime(pathname)
	const panel = useOpenSidePanel(pathname)
	// `/market` without an open plugin draws a single pane (`aside={null}`).
	const hasAside =
		stage.depth === 2 || (stage.aside && (pathname !== '/market' || stage.pageDetail))
	const sidePanel = useAnimatedSidePanel(panel, pathname, hasAside)
	// A second column, whoever draws it, takes the room the rail's labels would on a laptop.
	const beside = hasAside || panel !== null
	const mode = railMode(
		preference,
		beside ? 2 : stage.depth,
		(hasThreadSidebar && stage.depth === 2) || stage.nested,
	)
	const isPage = stage.nav && stage.depth === 0 && !stage.aside
	const pageRef = useRef<HTMLDivElement>(null)
	useSmoothScroll(pageRef, isPage)
	usePaneScroll(pageRef, isPage ? pageKeyOf(pathname, location.search) : null)

	if (!stage.nav) return <Outlet />

	return (
		<div
			data-stage-depth={stage.depth}
			data-side-panel={sidePanel.rendered === null ? undefined : ''}
			className="group/stage relative flex min-h-0 w-full flex-1 lg:overflow-hidden"
		>
			<ForumRail
				categories={categories}
				activeSlug={params.slug}
				canManageCategories={canManageCategories}
				pathname={pathname}
				root={root}
				mode={mode}
				preference={preference}
			/>
			{sidePanel.rendered !== null && (
				<SidePanel
					key={sidePanel.rendered.path}
					panel={sidePanel.rendered}
					open={sidePanel.open}
					entering={sidePanel.entering}
					collapseWidth={sidePanel.collapseWidth}
					onExitEnd={sidePanel.onExitEnd}
				/>
			)}
			{isPage ? (
				// A page beside the column: one scrolling pane with a reading width, opening with its head.
				<div
					ref={pageRef}
					data-page-pane
					data-head-pane="main"
					className="min-w-0 flex-1 px-4 py-5 [view-transition-name:stage-page] lg:overflow-x-hidden lg:overflow-y-auto lg:px-0 lg:pt-0 lg:pb-8"
				>
					<div className="min-h-full lg:overflow-x-clip lg:px-10">
						<div className={`mx-auto w-full ${pageWidthClass(stage.wide)}`}>
							<Outlet />
						</div>
					</div>
				</div>
			) : (
				<Outlet />
			)}
		</div>
	)
}

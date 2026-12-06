import { useLayoutEffect, useRef } from 'react'
import {
	NavigationType,
	Outlet,
	useLocation,
	useNavigationType,
	useParams,
	useRouteLoaderData,
} from 'react-router'

import type { Route } from './+types/forum-stage'
import { ForumRail } from '../components/shell/rail/rail'
import { useRailPreference } from '../components/shell/rail-state'
import {
	jumpPaneTo,
	readPaneScroll,
	rememberPaneScroll,
	useRememberPaneScroll,
	useSmoothScroll,
} from '../components/stage/smooth-scroll'
import { useStage } from '../components/stage/stage'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { railMode } from '../lib/rail'
import { stageShouldRevalidate } from '../lib/revalidate'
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

/** A page that fills its pane grows with the window: reading width on laptops, more on big screens. */
const WIDE_PAGE = 'max-w-[1180px] 2xl:max-w-[1400px] min-[1920px]:max-w-[1600px]'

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
	const mode = railMode(preference, stage.depth, hasThreadSidebar)
	const navType = useNavigationType()
	const pageKey = stage.nav && stage.depth === 0 ? `${location.pathname}${location.search}` : null
	const pageRef = useRef<HTMLDivElement>(null)
	useSmoothScroll(pageRef, stage.nav && stage.depth === 0)
	useRememberPaneScroll(pageRef, pageKey)
	const scrolledPage = useRef<string | null>(pageKey)
	useLayoutEffect(() => {
		const from = scrolledPage.current
		if (from === pageKey) return
		scrolledPage.current = pageKey
		const pane = pageRef.current
		if (from !== null && pane !== null) rememberPaneScroll(from, pane.scrollTop)
		if (pageKey === null || pane === null) return
		const cached = navType === NavigationType.Pop ? readPaneScroll(pageKey) : undefined
		jumpPaneTo(pane, cached ?? 0)
	}, [pageKey, navType])

	if (!stage.nav) return <Outlet />

	return (
		<div
			data-stage-depth={stage.depth}
			className="relative flex min-h-0 w-full flex-1 lg:overflow-hidden"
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
			{stage.depth === 0 ? (
				// A page beside the column: one scrolling pane with a reading width, opening with its head.
				<div
					ref={pageRef}
					className="min-w-0 flex-1 px-4 py-5 [view-transition-name:stage-page] lg:overflow-x-hidden lg:overflow-y-auto lg:px-10 lg:pt-0 lg:pb-8"
				>
					<div className={`mx-auto w-full ${stage.wide ? WIDE_PAGE : 'max-w-[1040px]'}`}>
						<Outlet />
					</div>
				</div>
			) : (
				<Outlet />
			)}
		</div>
	)
}

import { msg, t as tm } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { useLingui } from '@lingui/react/macro'
import {
	Blocks,
	Gauge,
	Globe,
	PackageCheck,
	Puzzle,
	ScrollText,
	Users,
	Wrench,
	type LucideIcon,
} from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { data, Outlet, useLocation, type ShouldRevalidateFunctionArgs } from 'react-router'

import type { Route } from './+types/admin'
import { MaliciousPlugins } from '../components/admin/plugin-safety'
import { SideNav } from '../components/stage/side-nav'
import { SidePanes, StageLink, useStage } from '../components/stage/stage'
import { PageHeader, PaneBar, SegmentNav } from '@pluxum/ui'
import { fetchAdminRuntimeJson } from '../lib/admin-p4'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { i18nOfRoot } from '../lib/i18n'
import { i18nFromRequest } from '../lib/i18n.server'
import { NO_PLUGIN_SAFETY, type PluginSafety } from '../lib/plugin-safety'
import { onlyPanelChanged } from '../lib/revalidate'
import { hasMarket } from '../lib/market'
import { marketEdition } from '../lib/market.server'
import { pageTitle } from '../lib/site'
import { defineStage } from '../lib/stage'

export const handle = defineStage({ layer: 'page', nav: true, wide: true, aside: true })

type Entry = Readonly<{ to: string; label: MessageDescriptor }>

type Section = Entry &
	Readonly<{
		icon: LucideIcon
		/** Pages of this section; the first one is where the section opens. */
		pages?: readonly Entry[]
	}>

/** The areas of /admin. */
const GROUPS: readonly Readonly<{ label?: MessageDescriptor; sections: readonly Section[] }>[] = [
	{
		sections: [{ to: '/admin/overview', label: msg`概览`, icon: Gauge }],
	},
	{
		label: msg`社区`,
		sections: [
			{ to: '/admin/site', label: msg`站点`, icon: Globe },
			{
				to: '/admin/users',
				label: msg`用户与权限`,
				icon: Users,
				pages: [
					{ to: '/admin/users', label: msg`用户` },
					{ to: '/admin/roles', label: msg`角色` },
					{ to: '/admin/check', label: msg`权限检查` },
				],
			},
		],
	},
	{
		label: msg`扩展`,
		sections: [
			{ to: '/admin/plugins', label: msg`插件`, icon: Puzzle },
			// One of these two at most, by the edition of the market this site has.
			{ to: '/admin/market', label: msg`插件市场`, icon: Blocks },
			{
				to: '/admin/market/review',
				label: msg`插件审核`,
				icon: PackageCheck,
			},
		],
	},
	{
		label: msg`系统`,
		sections: [
			{ to: '/admin/ops', label: msg`运维`, icon: Wrench },
			{ to: '/admin/audit', label: msg`审计`, icon: ScrollText },
		],
	},
]

const isUnder = (pathname: string, to: string) => pathname === to || pathname.startsWith(`${to}/`)

export function meta({ matches }: Route.MetaArgs): Route.MetaDescriptors {
	return [{ title: pageTitle(matches[0].loaderData, tm(i18nOfRoot(matches[0].loaderData))`管理`) }]
}

// The API refuses every /admin call without `admin.access` too; this keeps the frame from
// showing at all.
export async function loader({ request }: Route.LoaderArgs) {
	const forum = orThrow(await forumApi.meta(request))
	const { viewer } = forum
	if (!viewer.permissions.includes('admin.access')) {
		const i18n = await i18nFromRequest(request)
		throw data(viewer.user === null ? tm(i18n)`请先登录` : tm(i18n)`没有权限`, {
			status: viewer.user === null ? 401 : 403,
		})
	}
	const safety = await fetchAdminRuntimeJson<PluginSafety>(request, '/admin/plugin-safety')
	return {
		manageRoles: viewer.can.manageRoles,
		installsFromMarket: marketEdition() === 'client',
		reviewsMarket: hasMarket(forum) && viewer.permissions.includes('market.review'),
		pluginSafety: safety.ok ? safety.value : NO_PLUGIN_SAFETY,
	}
}

export function shouldRevalidate(args: ShouldRevalidateFunctionArgs): boolean {
	return onlyPanelChanged(args) ? false : args.defaultShouldRevalidate
}

export default function AdminRoute({ loaderData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const { pathname } = useLocation()
	const { manageRoles, installsFromMarket, reviewsMarket, pluginSafety } = loaderData
	const groups = GROUPS.map(({ label, sections: all }) => ({
		label,
		sections: all.filter(({ to }) =>
			to === '/admin/market'
				? installsFromMarket
				: to === '/admin/market/review'
					? reviewsMarket
					: true,
		),
	}))
	const sections = groups.flatMap((group) => group.sections)
	// Roles and checks need `roles.manage`; the list of accounts does not.
	const pagesOf = (section?: Section) => (manageRoles ? (section?.pages ?? []) : [])
	const current = sections.find((section) =>
		[section, ...(section.pages ?? [])].some((entry) => isUnder(pathname, entry.to)),
	)
	const pages = pagesOf(current)
	const currentPage = pages.find((page) => isUnder(pathname, page.to))

	// On a narrow screen the sections scroll sideways; the current one is always in view.
	const stripRef = useRef<HTMLDivElement>(null)
	useLayoutEffect(() => {
		const strip = stripRef.current
		const tab = strip?.querySelector('[aria-current="true"]')
		if (current === undefined || !strip || !tab) return
		const [view, box] = [strip.getBoundingClientRect(), tab.getBoundingClientRect()]
		if (box.left < view.left) strip.scrollLeft -= view.left - box.left
		else if (box.right > view.right) strip.scrollLeft += box.right - view.right
	}, [current])

	const sectionNav = (
		<>
			<PageHeader title={t`管理`} />
			<SideNav
				label={t`管理`}
				groups={groups.map((group) => ({
					label: group.label && i18n._(group.label),
					items: group.sections.map((section) => ({
						to: section.to,
						label: i18n._(section.label),
						icon: section.icon,
						active: section === current,
						pages: pagesOf(section).map((page) => ({
							to: page.to,
							label: i18n._(page.label),
							active: page === currentPage,
						})),
					})),
				}))}
			/>
		</>
	)
	const here = currentPage ?? current
	// A page with a column of its own (the plugins) draws the heads of its panes itself.
	const { nested } = useStage()

	// Wide screens have the sections as a column; a phone has them as a strip in the page's head.
	return (
		<SidePanes label={t`管理`} open icons aside={sectionNav}>
			{!nested && (
				<PaneBar>
					<p className="text-ink-strong truncate text-heading font-bold">
						{here === undefined ? t`管理` : i18n._(here.label)}
					</p>
				</PaneBar>
			)}
			<div className="contents lg:hidden [&>header]:[view-transition-name:stage-page-head]">
				<PageHeader
					bar={false}
					title={t`管理`}
					actions={
						<div ref={stripRef} className="min-w-0 overflow-x-auto">
							<SegmentNav
								label={t`管理`}
								name="admin-section"
								items={sections.map((section) => ({
									to: section.to,
									active: section === current,
									content: i18n._(section.label),
								}))}
							/>
						</div>
					}
				/>
			</div>
			{pages.length > 0 && (
				<nav
					aria-label={current && i18n._(current.label)}
					className="mb-4 flex gap-4 lg:hidden [view-transition-name:stage-page-tabs]"
				>
					{pages.map((page) => (
						<StageLink
							key={page.to}
							to={page.to}
							aria-current={page === currentPage ? 'page' : undefined}
							className={`py-1 text-ui ${
								page === currentPage
									? 'text-ink-strong font-bold'
									: 'text-ink-weak hover:text-ink-strong'
							}`}
						>
							{i18n._(page.label)}
						</StageLink>
					))}
				</nav>
			)}
			<div className={nested ? 'empty:hidden lg:px-10 lg:pt-4' : 'contents'}>
				<MaliciousPlugins alerts={pluginSafety.alerts} />
			</div>
			<Outlet />
		</SidePanes>
	)
}

import { msg, t as tm } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { useLingui } from '@lingui/react/macro'
import { useLayoutEffect, useRef } from 'react'
import { data, Outlet, useLocation, type ShouldRevalidateFunctionArgs } from 'react-router'

import type { Route } from './+types/admin'
import { MaliciousPlugins } from '../components/admin/plugin-safety'
import { StageLink } from '../components/stage/stage'
import { PageHeader, SegmentNav, TabIndicator } from '@pluxum/ui'
import { fetchAdminRuntimeJson } from '../lib/admin-p4'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { isExtensionRunning } from '../lib/extensions'
import { i18nOfRoot } from '../lib/i18n'
import { i18nFromRequest } from '../lib/i18n.server'
import { NO_PLUGIN_SAFETY, type PluginSafety } from '../lib/plugin-safety'
import { onlyPanelChanged } from '../lib/revalidate'
import { marketPagesOrigin } from '../lib/market.server'
import { pageTitle } from '../lib/site'
import { defineStage } from '../lib/stage'

export const handle = defineStage({ layer: 'page', nav: true, wide: true })

type Entry = Readonly<{ to: string; label: MessageDescriptor }>

type Section = Entry &
	Readonly<{
		/** Pages of this section; the first one is where the section opens. */
		pages: readonly Entry[]
	}>

/** The areas of /admin. */
const SECTIONS: readonly Section[] = [
	{ to: '/admin/overview', label: msg`概览`, pages: [] },
	{ to: '/admin/site', label: msg`站点`, pages: [] },
	{
		to: '/admin/users',
		label: msg`用户与权限`,
		pages: [
			{ to: '/admin/users', label: msg`用户` },
			{ to: '/admin/roles', label: msg`角色` },
			{ to: '/admin/check', label: msg`权限检查` },
		],
	},
	{ to: '/admin/plugins', label: msg`插件`, pages: [] },
	{
		to: '/admin/market',
		label: msg`插件市场`,
		pages: [
			{ to: '/admin/market', label: msg`浏览` },
			{ to: '/admin/market/review', label: msg`审核` },
		],
	},
	{ to: '/admin/ops', label: msg`运维`, pages: [] },
	{ to: '/admin/audit', label: msg`审计`, pages: [] },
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
		hasMarket: marketPagesOrigin() !== null,
		reviewsMarket:
			isExtensionRunning(forum, 'forum-market') && viewer.permissions.includes('market.review'),
		pluginSafety: safety.ok ? safety.value : NO_PLUGIN_SAFETY,
	}
}

export function shouldRevalidate(args: ShouldRevalidateFunctionArgs): boolean {
	return onlyPanelChanged(args) ? false : args.defaultShouldRevalidate
}

export default function AdminRoute({ loaderData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const { pathname } = useLocation()
	const { manageRoles, hasMarket, reviewsMarket, pluginSafety } = loaderData
	const sections = SECTIONS.filter(({ to }) => to !== '/admin/market' || hasMarket)
	const current = SECTIONS.find((section) =>
		[section, ...section.pages].some((entry) => isUnder(pathname, entry.to)),
	)
	// Roles and checks need `roles.manage`; the list of accounts does not.
	const maySeePages = current?.to === '/admin/market' ? reviewsMarket : manageRoles
	const pages = maySeePages ? (current?.pages ?? []) : []
	// The deepest page wins: the review desk is below the market's own page.
	const currentPage = pages.findLast((page) => isUnder(pathname, page.to))

	// On a narrow screen the sections scroll sideways; the current one is always in view.
	const stripRef = useRef<HTMLDivElement>(null)
	useLayoutEffect(() => {
		const strip = stripRef.current
		const tab = strip?.querySelector('[aria-current="page"]')
		if (current === undefined || !strip || !tab) return
		const [view, box] = [strip.getBoundingClientRect(), tab.getBoundingClientRect()]
		if (box.left < view.left) strip.scrollLeft -= view.left - box.left
		else if (box.right > view.right) strip.scrollLeft += box.right - view.right
	}, [current])

	return (
		<>
			<div className="contents [&>header]:[view-transition-name:stage-page-head]">
				<PageHeader
					title={t`管理`}
					actions={
						<div ref={stripRef} className="min-w-0 overflow-x-auto">
							<SegmentNav
								label={t`管理`}
								name="admin-section"
								items={sections.map((section) => ({
									to: section.to,
									active: section === current,
									content: <span className="whitespace-nowrap">{i18n._(section.label)}</span>,
								}))}
							/>
						</div>
					}
				/>
			</div>
			{pages.length > 0 && (
				<nav className="border-line-soft -mt-2 mb-5 flex gap-4 border-b [view-transition-name:stage-page-tabs]">
					{pages.map((page) => {
						const active = page === currentPage
						return (
							<StageLink
								key={page.to}
								to={page.to}
								aria-current={active ? 'page' : undefined}
								className={`relative pb-2 text-ui ${
									active ? 'text-ink-strong font-bold' : 'text-ink-weak hover:text-ink-strong'
								}`}
							>
								{i18n._(page.label)}
								{active && <TabIndicator name="admin-page" />}
							</StageLink>
						)
					})}
				</nav>
			)}
			<MaliciousPlugins alerts={pluginSafety.alerts} />
			<Outlet />
		</>
	)
}

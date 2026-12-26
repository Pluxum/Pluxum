import { msg, t as tm } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { Gauge, Globe, LayoutList, Plus, Users, type LucideIcon } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { data, Outlet, useLocation, type ShouldRevalidateFunctionArgs } from 'react-router'

import type { Route } from './+types/admin'
import { MaliciousPlugins } from '../components/admin/plugin-safety'
import { ModuleNav, type ModuleEntry } from '../components/admin/module-nav'
import { StatusDot } from '../components/admin/status-dot'
import { useModuleLayout } from '../components/admin/use-module-layout'
import { SideNav } from '../components/stage/side-nav'
import { SidePanes, StageLink, useStage } from '../components/stage/stage'
import { Notice, PageHeader, PaneBar, SegmentNav } from '@pluxum/ui'
import { getPluginMeta } from '../lib/admin-catalog'
import {
	byModuleOrder,
	CORE_MODULE,
	DEFAULT_GROUP_NAMES,
	MODULE_GROUPS,
	moduleGroup,
	moduleHealth,
	moduleIcon,
	moduleProblem,
	packageOf,
} from '../lib/admin-modules'
import { fetchAdminRuntimeJson, type AdminPluginsResponse } from '../lib/admin-p4'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { i18nOfRoot } from '../lib/i18n'
import { i18nFromRequest } from '../lib/i18n.server'
import type { ModuleLayout, StoredModuleLayout } from '../lib/module-layout'
import { localizedTitle } from '../lib/plugin-install'
import { NO_PLUGIN_SAFETY, type PluginSafety } from '../lib/plugin-safety'
import { onlyPanelChanged } from '../lib/revalidate'
import { hasClientMarket } from '../lib/market.server'
import { pageTitle } from '../lib/site'
import { defineStage } from '../lib/stage'

export const handle = defineStage({ layer: 'page', nav: true, wide: true, aside: true })

type Entry = Readonly<{ to: string; label: MessageDescriptor }>

type Fixed = Entry &
	Readonly<{
		icon: LucideIcon
		/** Pages of this section; the first one is where the section opens. */
		pages?: readonly Entry[]
		/** Its pages are only for those who may manage roles. */
		needsRoles?: boolean
	}>

/** The one page that belongs to no module, and the ones the forum core adds. */
const FIXED: readonly (readonly Fixed[])[] = [
	[
		{
			to: '/admin/overview',
			label: msg`概览`,
			icon: Gauge,
			pages: [
				{ to: '/admin/overview', label: msg`概览` },
				{ to: '/admin/ops', label: msg`运维` },
				{ to: '/admin/audit', label: msg`审计` },
			],
		},
	],
	[
		{ to: '/admin/site', label: msg`站点`, icon: Globe },
		{ to: '/admin/boards', label: msg`版块`, icon: LayoutList },
		{
			to: '/admin/users',
			label: msg`成员`,
			icon: Users,
			needsRoles: true,
			pages: [
				{ to: '/admin/users', label: msg`用户` },
				{ to: '/admin/roles', label: msg`角色` },
				{ to: '/admin/check', label: msg`权限检查` },
			],
		},
	],
]

/** A row of the sidebar, in the reader's language. */
type Section = Readonly<{
	to: string
	label: string
	icon: LucideIcon
	pages?: readonly Readonly<{ to: string; label: string }>[]
	needsRoles?: boolean
}>

/** What the pages below share with the frame. */
export type AdminOutlet = Readonly<{
	entries: readonly (ModuleEntry & Readonly<{ status: string }>)[]
	layout: ModuleLayout
	saveLayout: (next: ModuleLayout) => void
	installAvailable: boolean
	installsFromMarket: boolean
}>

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
	const [safety, plugins, arranged] = await Promise.all([
		fetchAdminRuntimeJson<PluginSafety>(request, '/admin/plugin-safety'),
		fetchAdminRuntimeJson<AdminPluginsResponse>(request, '/admin/plugins'),
		fetchAdminRuntimeJson<StoredModuleLayout>(request, '/admin/module-layout'),
	])
	const records = plugins.ok ? plugins.value.plugins : []
	return {
		manageRoles: viewer.can.manageRoles,
		installsFromMarket: hasClientMarket(),
		installAvailable: plugins.ok && plugins.value.installAvailable === true,
		modules: records
			.filter((plugin) => plugin.id !== CORE_MODULE)
			.map((plugin) => ({
				id: plugin.id,
				title: plugin.installed?.title,
				status: plugin.status,
				health: moduleHealth(plugin),
				problem: moduleProblem(plugin),
				packageName: packageOf(plugin),
			})),
		storedLayout: arranged.ok ? arranged.value : { layout: null, revision: 0 },
		pluginSafety: safety.ok ? safety.value : NO_PLUGIN_SAFETY,
	}
}

export function shouldRevalidate(args: ShouldRevalidateFunctionArgs): boolean {
	return onlyPanelChanged(args) ? false : args.defaultShouldRevalidate
}

export default function AdminRoute({ loaderData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const { pathname } = useLocation()
	const { manageRoles, installsFromMarket, installAvailable, modules, pluginSafety } = loaderData

	const titleOf = (module: (typeof modules)[number]) => {
		const known = getPluginMeta(module.id)
		if (known) return i18n._(known.title)
		return localizedTitle(module.title, i18n.locale) ?? module.id
	}
	const entries = modules.map((module) => ({
		id: module.id,
		label: titleOf(module),
		icon: moduleIcon(module.id),
		status: module.status,
		health: module.health,
		problem: module.problem,
	}))
	// Until an admin arranges them, modules are grouped as the catalog files them.
	const fallback: ModuleLayout = {
		groups: MODULE_GROUPS.map((group) => ({
			id: group,
			name: DEFAULT_GROUP_NAMES[group],
			modules: modules
				.filter((module) => moduleGroup(module.id) === group)
				.toSorted(byModuleOrder)
				.map((module) => module.id),
		})).filter((group) => group.modules.length > 0),
	}
	const {
		layout,
		save: saveLayout,
		error: layoutError,
	} = useModuleLayout(loaderData.storedLayout, fallback)
	const installPage = installsFromMarket ? '/admin/market' : '/admin/plugins/install'
	const addModule: readonly Section[] = installAvailable
		? [{ to: installPage, label: t`添加模块`, icon: Plus }]
		: []
	const groups: readonly Readonly<{ sections: readonly Section[] }>[] = FIXED.map((fixed, at) => ({
		sections: [
			...fixed.map((section) => ({
				...section,
				label: i18n._(section.label),
				pages: section.pages?.map((page) => ({ to: page.to, label: i18n._(page.label) })),
			})),
			// The way to get another module sits above the ones there are.
			...(at === FIXED.length - 1 ? addModule : []),
		],
	}))
	const sections: readonly Section[] = [
		...groups.flatMap((group) => group.sections),
		...entries.map((entry) => ({
			to: `/admin/plugins/${entry.id}`,
			label: entry.label,
			icon: entry.icon,
		})),
	]
	// Roles and checks need `roles.manage`; the list of accounts does not.
	const pagesOf = (section?: Section) => {
		if (section?.needsRoles === true && !manageRoles) return []
		return section?.pages ?? []
	}
	const current = sections.find((section) =>
		[section, ...(section.pages ?? [])].some((entry) => isUnder(pathname, entry.to)),
	)
	const pages = pagesOf(current)
	const currentPage = pages.find((page) => isUnder(pathname, page.to))
	const currentModule = modules.find((module) => isUnder(pathname, `/admin/plugins/${module.id}`))

	// A phone has no room for every module: its strip has one tab for them, which opens their list.
	const inModules = /^\/admin\/(plugins|market)(\/|$)/.test(pathname)
	const tabs = [
		...FIXED.flat().map((section) => ({
			to: section.to,
			active: !inModules && current?.to === section.to,
			content: i18n._(section.label),
		})),
		{ to: '/admin/plugins', active: inModules, content: t`模块` },
	]

	// The list itself is on the ops page; the module pages only say that it is not working.
	const safetyAlarmed =
		pluginSafety.list !== null && (pluginSafety.list.error !== null || pluginSafety.list.expired)

	// On a narrow screen the sections scroll sideways; the current one is always in view.
	const openTab = tabs.find((tab) => tab.active)?.to
	const stripRef = useRef<HTMLDivElement>(null)
	useLayoutEffect(() => {
		const strip = stripRef.current
		const tab = strip?.querySelector('[aria-current="true"]')
		if (openTab === undefined || !strip || !tab) return
		const [view, box] = [strip.getBoundingClientRect(), tab.getBoundingClientRect()]
		if (box.left < view.left) strip.scrollLeft -= view.left - box.left
		else if (box.right > view.right) strip.scrollLeft += box.right - view.right
	}, [openTab])

	const navOf = (items: readonly Section[]) =>
		items.map((section) => ({
			to: section.to,
			label: section.label,
			icon: section.icon,
			active: section.to === current?.to,
			// Only the open section lists its pages, which keeps the column short.
			pages: (section.to === current?.to ? pages : []).map((page) => ({
				to: page.to,
				label: page.label,
				active: page === currentPage,
			})),
		}))
	const sectionNav = (
		<>
			<PageHeader title={t`管理`} />
			<div className="space-y-4 side-icons:space-y-0.5">
				<SideNav
					label={t`管理`}
					groups={groups.map((group) => ({ items: navOf(group.sections) }))}
				/>
				<ModuleNav
					entries={entries}
					layout={layout}
					onChange={saveLayout}
					activeId={currentModule?.id}
				/>
			</div>
		</>
	)
	const here = currentPage ?? current
	// A page with a column of its own draws the heads of its panes itself.
	const { nested } = useStage()

	// Wide screens have the sections as a column; a phone has them as a strip in the page's head.
	return (
		<SidePanes label={t`管理`} open icons aside={sectionNav}>
			{!nested && (
				<PaneBar>
					<div className="flex min-w-0 items-center gap-2.5">
						<p className="text-ink-strong truncate text-heading font-bold">
							{here?.label ?? t`管理`}
						</p>
						{currentModule && (
							<>
								<StatusDot health={currentModule.health} problem={currentModule.problem} />
								<span className="text-ink-faint truncate font-mono text-meta">
									{currentModule.packageName}
								</span>
							</>
						)}
					</div>
				</PaneBar>
			)}
			<div className="contents lg:hidden [&>header]:[view-transition-name:stage-page-head]">
				<PageHeader
					bar={false}
					title={t`管理`}
					actions={
						<div ref={stripRef} className="min-w-0 overflow-x-auto">
							<SegmentNav label={t`管理`} name="admin-section" items={tabs} />
						</div>
					}
				/>
			</div>
			{pages.length > 0 && (
				<nav
					aria-label={current?.label}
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
							{page.label}
						</StageLink>
					))}
				</nav>
			)}
			<div className={nested ? 'empty:hidden lg:px-10 lg:pt-4' : 'contents'}>
				<MaliciousPlugins alerts={pluginSafety.alerts} />
				{inModules && safetyAlarmed && (
					<Notice tone="warning">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span>
								<Trans>安全清单过期或读取失败</Trans>
							</span>
							<StageLink to="/admin/ops" className="text-ink-strong text-meta font-bold underline">
								<Trans>前往运维页</Trans>
							</StageLink>
						</div>
					</Notice>
				)}
				{layoutError !== undefined && <Notice tone="danger">{layoutError}</Notice>}
			</div>
			<Outlet
				context={
					{
						entries,
						layout,
						saveLayout,
						installAvailable,
						installsFromMarket,
					} satisfies AdminOutlet
				}
			/>
		</SidePanes>
	)
}

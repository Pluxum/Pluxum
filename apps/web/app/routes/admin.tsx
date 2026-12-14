import { msg, t as tm } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { useLingui } from '@lingui/react/macro'
import { data, Outlet, useLocation } from 'react-router'

import type { Route } from './+types/admin'
import { StageLink } from '../components/stage/stage'
import { PageHeader, SegmentIndicator, TabIndicator } from '../components/ui/display'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { i18nOfRoot } from '../lib/i18n'
import { i18nFromRequest } from '../lib/i18n.server'
import { pageTitle } from '../lib/site'
import { defineStage } from '../lib/stage'

export const handle = defineStage({ layer: 'page', nav: true })

type Entry = Readonly<{ to: string; label: MessageDescriptor }>

type Section = Entry &
	Readonly<{
		/** Pages of this section; the first one is where the section opens. */
		pages: readonly Entry[]
	}>

/** The areas of /admin; more (plugins, operations, audit) join this list. */
const SECTIONS: readonly Section[] = [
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
]

const isUnder = (pathname: string, to: string) => pathname === to || pathname.startsWith(`${to}/`)

export function meta({ matches }: Route.MetaArgs): Route.MetaDescriptors {
	return [{ title: pageTitle(matches[0].loaderData, tm(i18nOfRoot(matches[0].loaderData))`管理`) }]
}

// The API refuses every /admin call without `admin.access` too; this keeps the frame from
// showing at all.
export async function loader({ request }: Route.LoaderArgs) {
	const { viewer } = orThrow(await forumApi.meta(request))
	if (!viewer.permissions.includes('admin.access')) {
		const i18n = await i18nFromRequest(request)
		throw data(viewer.user === null ? tm(i18n)`请先登录` : tm(i18n)`没有权限`, {
			status: viewer.user === null ? 401 : 403,
		})
	}
	return { manageRoles: viewer.can.manageRoles }
}

export default function AdminRoute({ loaderData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const { pathname } = useLocation()
	const { manageRoles } = loaderData
	const current = SECTIONS.find((section) =>
		[section, ...section.pages].some((entry) => isUnder(pathname, entry.to)),
	)
	// Roles and checks need `roles.manage`; the list of accounts does not.
	const pages = manageRoles ? (current?.pages ?? []) : []

	return (
		<>
			<PageHeader
				title={t`管理`}
				actions={
					<nav
						aria-label={t`管理`}
						className="border-line bg-panel isolate inline-flex rounded-[2px] border p-0.5 text-meta"
					>
						{SECTIONS.map((section) => (
							<StageLink
								key={section.to}
								to={section.to}
								aria-current={section === current ? 'page' : undefined}
								className={`relative rounded-[2px] px-2.5 py-1 ${
									section === current
										? 'text-ink-strong font-bold'
										: 'text-ink-weak hover:text-ink-strong'
								}`}
							>
								{section === current && <SegmentIndicator name="admin-section" />}
								{i18n._(section.label)}
							</StageLink>
						))}
					</nav>
				}
			/>
			{pages.length > 0 && (
				<nav className="border-line-soft -mt-2 mb-5 flex gap-4 border-b">
					{pages.map((page) => {
						const active = isUnder(pathname, page.to)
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
			<Outlet />
		</>
	)
}

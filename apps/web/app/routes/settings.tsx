import type { MessageDescriptor } from '@lingui/core'
import { msg, t as tm } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import {
	ArrowLeft,
	Bell,
	CalendarClock,
	Code2,
	ShieldCheck,
	User,
	type LucideIcon,
} from 'lucide-react'
import { data } from 'react-router'

import type { Route } from './+types/settings'
import { SideNav } from '../components/stage/side-nav'
import { SidePanes, StageLink } from '../components/stage/stage'
import { EmptyState, PageHeader } from '@pluxum/ui'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { i18nOfRoot } from '../lib/i18n'
import { i18nFromRequest } from '../lib/i18n.server'
import { useSettingsSectionLabel } from '../lib/settings-sections'
import { pageTitle } from '../lib/site'
import { defineStage } from '../lib/stage'
import { ProfileSlots, useAvailableSettingsSections, type SettingsSection } from '../slots/slots'

export const handle = defineStage({ layer: 'page', nav: true, aside: true })

const TITLE: MessageDescriptor = msg`设置`
const ICONS: Readonly<Record<SettingsSection, LucideIcon>> = {
	profile: User,
	notifications: Bell,
	security: ShieldCheck,
	schedule: CalendarClock,
	developer: Code2,
}

export function meta({ matches }: Route.MetaArgs): Route.MetaDescriptors {
	const root = matches[0].loaderData
	return [{ title: pageTitle(root, i18nOfRoot(root)._(TITLE)) }]
}

export async function loader({ request }: Route.LoaderArgs) {
	const { user } = orThrow(await forumApi.meta(request)).viewer
	if (user === null) {
		throw data(tm(await i18nFromRequest(request))`请先登录`, { status: 401 })
	}
	return orThrow(await forumApi.userProfile(request, user.handle))
}

/**
 * `/settings/:section?`: the member's own settings, filled by running extensions. The sections are
 * the page's second column; a phone lists them first and opens one.
 */
export default function SettingsRoute({ loaderData: profile, params }: Route.ComponentProps) {
	const { t } = useLingui()
	const sections = useAvailableSettingsSections(true, profile.can.edit)
	const labelOf = useSettingsSectionLabel()
	const asked = sections.find((section) => section === params.section)
	const shown = asked ?? sections[0]
	if (shown === undefined) {
		return (
			<SidePanes label={t`设置分类`} aside={null} open>
				<PageHeader title={t`设置`} />
				<EmptyState icon={User} title={t`暂无可用的设置`} />
			</SidePanes>
		)
	}
	return (
		<SidePanes
			label={t`设置分类`}
			open={asked !== undefined}
			icons
			aside={
				<>
					<PageHeader title={t`设置`} />
					<SideNav
						label={t`设置分类`}
						groups={[
							{
								items: sections.map((section) => ({
									to: `/settings/${section}`,
									label: labelOf(section),
									icon: ICONS[section],
									active: section === asked,
									standIn: asked === undefined && section === shown,
								})),
							},
						]}
					/>
				</>
			}
		>
			<div className="mx-auto max-w-[840px]">
				<StageLink
					to="/settings"
					className="text-ink-weak hover:text-ink-strong mb-2 inline-flex items-center gap-1 text-meta lg:hidden"
				>
					<ArrowLeft aria-hidden size={14} />
					{t`设置`}
				</StageLink>
				<PageHeader title={labelOf(shown)} />
				<div className="flex flex-col gap-3.5 [&_section>div:first-child]:mb-1.5 [&_section>div:first-child]:min-h-0">
					<ProfileSlots profile={profile} section="settings" settingsSection={shown} />
				</div>
			</div>
		</SidePanes>
	)
}

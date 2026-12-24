import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useRouteLoaderData } from 'react-router'

import type { loader as rootLoader } from '../root'
import type { SettingsSection } from '../slots/slots'

const SETTINGS_SECTION_LABEL = {
	profile: msg`基本资料`,
	notifications: msg`通知与隐私`,
	security: msg`账号安全`,
	schedule: msg`定时与胶囊`,
	developer: msg`开发者与联邦`,
} as const satisfies Record<SettingsSection, ReturnType<typeof msg>>

/** Names a settings section; the developers' one by which of its two extensions run. */
export function useSettingsSectionLabel(): (section: SettingsSection) => string {
	const { i18n } = useLingui()
	const slots = useRouteLoaderData<typeof rootLoader>('root')?.meta?.uiSlots ?? []
	const runs = (extId: string) =>
		slots.some((entry) => entry.slot === 'user.profile.tabs' && entry.extId === extId)
	return (section) => {
		if (section === 'developer') {
			if (!runs('forum-activitypub')) return i18n._(msg`开发者接入`)
			if (!runs('forum-agents')) return i18n._(msg`联邦社交`)
		}
		return i18n._(SETTINGS_SECTION_LABEL[section])
	}
}

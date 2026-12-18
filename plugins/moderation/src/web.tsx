// Frontend entry of @pluxum/moderation: one spec per extension ID this package serves. The host
// mounts an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { moderationPage } from './web/moderation/moderation-page.tsx'
import { ReportAction } from './web/moderation/report-button.tsx'
import { UserBanManagement, UserBanTab } from './web/moderation/user-ban-tab.tsx'

export const webPlugins = defineWebPlugins({
	'forum-moderation': {
		pages: [moderationPage],
		slots: {
			'post.actions': ReportAction,
			'user.profile.tabs': UserBanTab,
			'user.manage': UserBanManagement,
		},
	},
})

// Frontend entry of @pluxum/moderation: one spec per extension ID this package serves. The host
// mounts an extension's components only while `/meta` lists it.
//   forum-moderation: the moderation page, the report action and the ban tabs.
//   forum-trust:      the trust badge, the heartbeat and the trust tab.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { moderationPage } from './web/moderation/moderation-page.tsx'
import { ReportAction } from './web/moderation/report-button.tsx'
import { UserBanManagement, UserBanTab } from './web/moderation/user-ban-tab.tsx'
import { TrustBadge, TrustHeartbeat, TrustTab } from './web/trust/trust.tsx'

export const webPlugins = defineWebPlugins({
	'forum-moderation': {
		pages: [moderationPage],
		slots: {
			'post.actions': ReportAction,
			'user.profile.tabs': UserBanTab,
			'user.manage': UserBanManagement,
		},
	},
	'forum-trust': {
		slots: {
			'user.header': TrustBadge,
			'thread.view': TrustHeartbeat,
			'user.profile.tabs': TrustTab,
		},
	},
})

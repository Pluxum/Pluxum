// Frontend entry of @pluxum/trust: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { TrustBadge, TrustHeartbeat, TrustTab } from './web/trust/trust.tsx'

export const webPlugins = defineWebPlugins({
	'forum-trust': {
		slots: {
			'user.header': TrustBadge,
			'thread.view': TrustHeartbeat,
			'user.profile.tabs': TrustTab,
		},
	},
})

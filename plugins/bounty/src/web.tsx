// Frontend entry of @pluxum/bounty: the bounty toggle in the composer, the award action and banner
// on answers, and the points badge and tab. The host mounts them only while `/meta` lists forum-bounty.
import { defineWebPlugins } from '@pluxum/sdk/web'

import {
	AwardBountyAction,
	BountyBadge,
	BountyBanner,
	BountyToolbarButton,
	PointsBadge,
	PointsTab,
} from './web/bounty/bounty.tsx'

export const webPlugins = defineWebPlugins({
	'forum-bounty': {
		slots: {
			'composer.toolbar': BountyToolbarButton,
			'post.actions': AwardBountyAction,
			'thread.badges': BountyBadge,
			'post.after': BountyBanner,
			'user.header': PointsBadge,
			'user.profile.tabs': PointsTab,
		},
	},
})

// Frontend entry of @pluxum/follows: follow buttons and the follow settings.
// The host mounts it only while `/meta` lists forum-follows.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { CategoryFollow, FollowSettings, UserFollow } from './web/follows/follow.tsx'

export const webPlugins = defineWebPlugins({
	'forum-follows': {
		slots: {
			'user.header': UserFollow,
			'category.header': CategoryFollow,
			'user.profile.tabs': FollowSettings,
		},
	},
})

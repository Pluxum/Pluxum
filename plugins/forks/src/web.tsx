// Frontend entry of @pluxum/forks: 「分叉为新主题」 in a post's menu, the source banner of a fork and
// the list of forks under a floor. The host mounts it only while `/meta` lists forum-forks.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { ForkAction, ForkedFromBanner, ForkedToFooter } from './web/forks/forks.tsx'

export const webPlugins = defineWebPlugins({
	'forum-forks': {
		slots: {
			'post.actions': ForkAction,
			'post.before': ForkedFromBanner,
			'post.footer': ForkedToFooter,
		},
	},
})

// Frontend entry of @pluxum/posts: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { ReactionsFooter } from './web/reactions/reactions'

export const webPlugins = defineWebPlugins({
	'forum-reactions': { slots: { 'post.footer': ReactionsFooter } },
	'forum-mentions': {
		editor: () => import('./web/mentions/editor').then((module) => module.mentionsEditor),
	},
})

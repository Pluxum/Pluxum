// Frontend entry of @pluxum/posts: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { OutlineSidebar } from './web/outline/outline'
import { MarkThreadRead } from './web/reads/mark-read'
import { ReactionsFooter } from './web/reactions/reactions'
import { RevivalDivider, RevivedBadge } from './web/revive/revive'
import { AcceptAction, AcceptedMark, SolutionPin, SolvedBadge } from './web/solved/solved'

export const webPlugins = defineWebPlugins({
	'forum-reactions': { slots: { 'post.footer': ReactionsFooter } },
	'forum-revive': { slots: { 'thread.badges': RevivedBadge, 'post.before': RevivalDivider } },
	'forum-reads': { slots: { 'thread.view': MarkThreadRead } },
	'forum-outline': { slots: { 'thread.sidebar': OutlineSidebar } },
	'forum-solved': {
		slots: {
			'post.actions': AcceptAction,
			'post.footer': AcceptedMark,
			'post.after': SolutionPin,
			'thread.badges': SolvedBadge,
		},
	},
	'forum-mentions': {
		editor: () => import('./web/mentions/editor').then((module) => module.mentionsEditor),
	},
})

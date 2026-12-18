// Frontend entry of @pluxum/modes: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import {
	AnonymousBadge,
	AnonymousRevealFooter,
	AnonymousToolbarToggle,
} from './web/anonymous/anonymous.tsx'
import { LiveAction, LiveBadge, LiveHeader, LiveToolbarToggle } from './web/live/live.tsx'
import { AddPollAction, PollBadge, PollFooter, PollToolbarButton } from './web/polls/polls.tsx'
import {
	CapsuleBadge,
	CapsuleFooter,
	ScheduleTab,
	ScheduleToolbarButton,
} from './web/schedule/schedule.tsx'
import { WikiAction, WikiBadge, WikiFooter } from './web/wiki/wiki.tsx'

export const webPlugins = defineWebPlugins({
	'forum-anonymous': {
		slots: {
			'composer.toolbar': AnonymousToolbarToggle,
			'thread.badges': AnonymousBadge,
			'post.footer': AnonymousRevealFooter,
		},
	},
	'forum-wiki': {
		slots: {
			'post.actions': WikiAction,
			'thread.badges': WikiBadge,
			'post.footer': WikiFooter,
		},
	},
	'forum-live': {
		slots: {
			'thread.badges': LiveBadge,
			'thread.header': LiveHeader,
			'post.actions': LiveAction,
			'composer.toolbar': LiveToolbarToggle,
		},
	},
	'forum-schedule': {
		slots: {
			'composer.toolbar': ScheduleToolbarButton,
			'thread.badges': CapsuleBadge,
			'post.footer': CapsuleFooter,
			'user.profile.tabs': ScheduleTab,
		},
	},
	'forum-polls': {
		slots: {
			'post.footer': PollFooter,
			'composer.toolbar': PollToolbarButton,
			'post.actions': AddPollAction,
			'thread.badges': PollBadge,
		},
	},
})

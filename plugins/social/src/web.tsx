// Frontend entry of @pluxum/social: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
//   forum-follows:  follow buttons and the follow settings.
//   forum-messages: the inbox button, the 「私信」 button on a member, the message settings and the
//                   inbox page (`/messages`, with a conversation at `/messages/:id`).
//   forum-presence: who is reading a thread and who is typing a reply.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { CategoryFollow, FollowSettings, UserFollow } from './web/follows/follow.tsx'
import { MessageSettings, MessagesButton, MessageUserButton } from './web/messages/messages.tsx'
import { messagesPage } from './web/messages/messages-page.tsx'
import { PresenceHeader, PresenceReporter } from './web/presence/presence.tsx'

export const webPlugins = defineWebPlugins({
	'forum-follows': {
		slots: {
			'user.header': UserFollow,
			'category.header': CategoryFollow,
			'user.profile.tabs': FollowSettings,
		},
	},
	'forum-messages': {
		pages: [messagesPage],
		slots: {
			'shell.actions': MessagesButton,
			'user.header': MessageUserButton,
			'user.profile.tabs': MessageSettings,
		},
	},
	'forum-presence': {
		slots: { 'thread.header': PresenceHeader, 'thread.view': PresenceReporter },
	},
})

// Frontend entry of @pluxum/messages: the inbox button, the 「私信」 button on a member, the message
// settings and the inbox page (`/messages`, with a conversation at `/messages/:id`).
// The host mounts it only while `/meta` lists forum-messages.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { MessageSettings, MessagesButton, MessageUserButton } from './web/messages/messages.tsx'
import { messagesPage } from './web/messages/messages-page.tsx'

export const webPlugins = defineWebPlugins({
	'forum-messages': {
		pages: [messagesPage],
		slots: {
			'shell.actions': MessagesButton,
			'user.header': MessageUserButton,
			'user.profile.tabs': MessageSettings,
		},
	},
})

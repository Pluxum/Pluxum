// Frontend entry of @pluxum/messages: the inbox button, the 「私信」 button on a member and the message settings.
// The host mounts it only while `/meta` lists forum-messages.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { MessageSettings, MessagesButton, MessageUserButton } from './web/messages/messages'

export const webPlugins = defineWebPlugins({
	'forum-messages': {
		slots: {
			'shell.actions': MessagesButton,
			'user.header': MessageUserButton,
			'user.profile.tabs': MessageSettings,
		},
	},
})

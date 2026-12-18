// Frontend entry of @pluxum/presence: who is reading a thread and who is typing a reply.
// The host mounts it only while `/meta` lists forum-presence.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { PresenceHeader, PresenceReporter } from './web/presence/presence.tsx'

export const webPlugins = defineWebPlugins({
	'forum-presence': {
		slots: { 'thread.header': PresenceHeader, 'thread.view': PresenceReporter },
	},
})

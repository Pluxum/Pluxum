// Frontend entry of @pluxum/notifications: one spec per extension ID this package serves. The host
// mounts an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { NotificationBell } from './web/notifications/bell'

export const webPlugins = defineWebPlugins({
	'forum-notifications': { slots: { 'shell.actions': NotificationBell } },
})

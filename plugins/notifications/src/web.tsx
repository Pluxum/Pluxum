// Frontend entry of @pluxum/notifications: the bell and the notifications page (`/notifications`), one
// spec per extension ID this package serves. The host
// mounts an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { NotificationBell } from './web/notifications/bell.tsx'
import { notificationsPage } from './web/notifications/notifications-page.tsx'

export const webPlugins = defineWebPlugins({
	'forum-notifications': {
		slots: { 'shell.actions': NotificationBell },
		pages: [notificationsPage],
	},
})

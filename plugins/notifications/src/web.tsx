// Frontend entry of @pluxum/notifications: one spec per extension ID this package serves. The host
// mounts an extension's components only while `/meta` lists it.
//   forum-notifications: the bell and the notifications page (`/notifications`).
//   forum-mail:          the mail notice settings in the profile.
//   forum-push:          the push notice settings in the profile.
//   forum-digest:        the while-you-were-away banner, the presence report behind it and the
//                        digest settings.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { AwayRecapBanner, DigestSettings, PresenceReport } from './web/digest/digest.tsx'
import { MailSettings } from './web/mail/mail-settings.tsx'
import { NotificationBell } from './web/notifications/bell.tsx'
import { notificationsPage } from './web/notifications/notifications-page.tsx'
import { PushSettings } from './web/push/push-settings.tsx'
export { unsubscribeThisBrowser } from './web/push/push-settings.tsx'

export const webPlugins = defineWebPlugins({
	'forum-notifications': {
		slots: { 'shell.actions': NotificationBell },
		pages: [notificationsPage],
	},
	'forum-mail': { slots: { 'user.profile.tabs': MailSettings } },
	'forum-push': { slots: { 'user.profile.tabs': PushSettings } },
	'forum-digest': {
		slots: {
			'shell.notice': PresenceReport,
			'home.banner': AwayRecapBanner,
			'user.profile.tabs': DigestSettings,
		},
	},
})

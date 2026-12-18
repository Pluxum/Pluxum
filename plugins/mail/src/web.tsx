// Frontend entry of @pluxum/mail: the mail notice settings in the profile.
// The host mounts it only while `/meta` lists forum-mail.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { MailSettings } from './web/mail/mail-settings.tsx'

export const webPlugins = defineWebPlugins({
	'forum-mail': { slots: { 'user.profile.tabs': MailSettings } },
})

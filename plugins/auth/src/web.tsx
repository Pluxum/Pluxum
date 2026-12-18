// Frontend entry of @pluxum/auth: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { AccountSettings } from './web/accounts/account-settings'
import { UnverifiedNotice } from './web/accounts/unverified-notice'

export const webPlugins = defineWebPlugins({
	'forum-accounts': {
		slots: { 'user.profile.tabs': AccountSettings, 'shell.notice': UnverifiedNotice },
	},
})

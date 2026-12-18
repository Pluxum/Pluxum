// Frontend entry of @pluxum/push: the push notice settings in the profile.
// The host mounts it only while `/meta` lists forum-push.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { PushSettings } from './web/push/push-settings.tsx'

export const webPlugins = defineWebPlugins({
	'forum-push': { slots: { 'user.profile.tabs': PushSettings } },
})

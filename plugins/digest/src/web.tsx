// Frontend entry of @pluxum/digest: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { AwayRecapBanner, DigestSettings } from './web/digest/digest.tsx'

export const webPlugins = defineWebPlugins({
	'forum-digest': {
		slots: { 'home.banner': AwayRecapBanner, 'user.profile.tabs': DigestSettings },
	},
})

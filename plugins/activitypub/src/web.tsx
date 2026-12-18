// Frontend entry of @pluxum/activitypub: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { FediverseTab } from './web/activitypub/activitypub.tsx'

export const webPlugins = defineWebPlugins({
	'forum-activitypub': { slots: { 'user.profile.tabs': FediverseTab } },
})

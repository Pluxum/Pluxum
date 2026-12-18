// Frontend entry of @pluxum/collections: 「收藏到…」 in a post's menu, a member's collections tab and
// the collection page (`/collections/:collectionId`, a list that opens threads beside it). The host
// serves them only while `/meta` lists forum-collections.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { collectionPage } from './web/collections/collection-page.tsx'
import { ProfileCollections, SaveAction } from './web/collections/collections.tsx'

export const webPlugins = defineWebPlugins({
	'forum-collections': {
		slots: { 'post.actions': SaveAction, 'user.profile.tabs': ProfileCollections },
		pages: [collectionPage],
	},
})

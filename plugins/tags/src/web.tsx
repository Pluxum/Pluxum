// Frontend entry of @pluxum/tags: the topic page (`/tags/:name`, a list that opens threads beside
// it) and 「热门话题」 on the home page. The host serves them only while `/meta` lists forum-tags.
// The editor's `#` suggestions load with the editor (`editor`).
import { defineWebPlugins } from '@pluxum/sdk/web'

import { HotTags } from './web/tags/hot-tags.tsx'
import { tagPage } from './web/tags/tag-page.tsx'

export const webPlugins = defineWebPlugins({
	'forum-tags': {
		slots: { 'home.sidebar': HotTags },
		pages: [tagPage],
		editor: () => import('./web/tags/editor.ts').then((module) => module.tagsEditor),
	},
})

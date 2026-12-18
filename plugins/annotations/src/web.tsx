// Frontend entry of @pluxum/annotations: the selection-annotation toggle, highlights layer and the
// per-post annotation list. The host mounts them only while `/meta` lists forum-annotations.
import { defineWebPlugins } from '@pluxum/sdk/web'

import {
	AnnotationFooter,
	AnnotationLayer,
	AnnotationToggle,
} from './web/annotations/annotations.tsx'

export const webPlugins = defineWebPlugins({
	'forum-annotations': {
		slots: {
			'thread.header': AnnotationToggle,
			'post.footer': AnnotationFooter,
			'thread.view': AnnotationLayer,
		},
	},
})

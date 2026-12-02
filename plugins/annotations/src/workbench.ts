import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const AnnotationsStatus = v.pipe(
	v.object({
		total: count('批注总数'),
		annotatedPosts: count('被批注楼层'),
	}),
	f.formMeta({ title: '划词评论' }),
)
export type AnnotationsStatus = v.InferOutput<typeof AnnotationsStatus>

export const AnnotationsWorkbench = workbench.define(import.meta.url, {
	annotations: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(AnnotationsStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/annotations',
			title: '划词评论',
			icon: 'message-chatbot',
			navigation: { label: '划词评论', group: { id: 'forum', label: '论坛' } },
			order: 133,
		},
	}),
})

import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const TagsStatus = v.pipe(
	v.object({
		tags: v.pipe(v.number(), v.integer(), f.formMeta({ title: '话题数' })),
		threads: v.pipe(v.number(), v.integer(), f.formMeta({ title: '带话题的帖子' })),
	}),
	f.formMeta({ title: '话题状态' }),
)
export type TagsStatus = v.InferOutput<typeof TagsStatus>

export const TagsWorkbench = workbench.define(import.meta.url, {
	tags: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(TagsStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/tags',
			title: '话题',
			icon: 'text-recognition',
			navigation: { label: '话题', group: { id: 'forum-content', label: '内容与互动' } },
			order: 126,
		},
	}),
})

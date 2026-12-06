import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const CollectionsStatus = v.pipe(
	v.object({
		collections: count('收藏夹'),
		public: count('其中公开'),
		items: count('收藏的帖子'),
		follows: count('关注数'),
	}),
	f.formMeta({ title: '收藏夹状态' }),
)
export type CollectionsStatus = v.InferOutput<typeof CollectionsStatus>

export const CollectionsWorkbench = workbench.define(import.meta.url, {
	collections: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(CollectionsStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/collections',
			title: '收藏夹',
			icon: 'receipt',
			navigation: { label: '收藏夹', group: { id: 'forum-content', label: '内容与互动' } },
			order: 127,
		},
	}),
})

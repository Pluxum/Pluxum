import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const ReactionsStatus = v.pipe(
	v.object({
		likeWeight: v.pipe(v.number(), v.integer(), f.formMeta({ title: '点赞热度分' })),
		usefulWeight: v.pipe(v.number(), v.integer(), f.formMeta({ title: '「有用」热度分' })),
		usefulCategories: v.pipe(v.array(v.string()), f.formMeta({ title: '开启「有用」的版块' })),
		likes: v.pipe(v.number(), v.integer(), f.formMeta({ title: '累计点赞数' })),
		usefuls: v.pipe(v.number(), v.integer(), f.formMeta({ title: '累计「有用」数' })),
	}),
	f.formMeta({ title: '互动反应状态' }),
)
export type ReactionsStatus = v.InferOutput<typeof ReactionsStatus>

export const ReactionsWorkbench = workbench.define(import.meta.url, {
	reactions: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(ReactionsStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/reactions',
			title: '互动反应',
			icon: 'chart-bar',
			navigation: { label: '互动反应', group: { id: 'forum', label: '论坛' } },
			order: 80,
		},
	}),
})

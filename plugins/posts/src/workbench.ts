import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const int = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const ReactionsStatus = v.pipe(
	v.object({
		likeWeight: int('点赞热度分'),
		usefulWeight: int('「有用」热度分'),
		usefulCategories: v.pipe(v.array(v.string()), f.formMeta({ title: '开启「有用」的版块' })),
		likes: int('累计点赞'),
		usefuls: int('累计「有用」'),
	}),
	f.formMeta({ title: '点赞与「有用」' }),
)
export type ReactionsStatus = v.InferOutput<typeof ReactionsStatus>

const ReviveStatus = v.pipe(
	v.object({
		dormantDays: int('沉睡天数'),
		revivals: int('顶起次数'),
		recent: int('近 7 天'),
	}),
	f.formMeta({ title: '老帖被顶起' }),
)
export type ReviveStatus = v.InferOutput<typeof ReviveStatus>

const FeaturesStatus = v.pipe(
	v.object({ on: v.pipe(v.array(v.string()), f.formMeta({ title: '运行中' })) }),
	f.formMeta({ title: '功能' }),
)
export type FeaturesStatus = v.InferOutput<typeof FeaturesStatus>

export const PostsWorkbench = workbench.define(import.meta.url, {
	interactions: workbench.content({
		document: './workbench.md',
		slots: {
			features: workbench.data(FeaturesStatus),
			reactions: workbench.data(ReactionsStatus),
			revive: workbench.data(ReviveStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/interactions',
			title: '互动',
			icon: 'chart-bar',
			navigation: { label: '互动', group: { id: 'forum-content', label: '内容与互动' } },
			order: 80,
		},
	}),
})

import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const ReviveStatus = v.pipe(
	v.object({
		dormantDays: v.pipe(v.number(), v.integer(), f.formMeta({ title: '沉睡天数' })),
		revivals: v.pipe(v.number(), v.integer(), f.formMeta({ title: '顶起次数' })),
		recent: v.pipe(v.number(), v.integer(), f.formMeta({ title: '近 7 天' })),
	}),
	f.formMeta({ title: '老帖被顶起' }),
)
export type ReviveStatus = v.InferOutput<typeof ReviveStatus>

export const ReviveWorkbench = workbench.define(import.meta.url, {
	revive: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(ReviveStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/revive',
			title: '老帖被顶起',
			icon: 'history',
			navigation: { label: '老帖被顶起', group: { id: 'forum', label: '论坛' } },
			order: 129,
		},
	}),
})

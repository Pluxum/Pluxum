import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const PollsStatus = v.pipe(
	v.object({
		polls: v.pipe(v.number(), v.integer(), f.formMeta({ title: '投票数' })),
		votes: v.pipe(v.number(), v.integer(), f.formMeta({ title: '选票数' })),
	}),
	f.formMeta({ title: '投票状态' }),
)
export type PollsStatus = v.InferOutput<typeof PollsStatus>

export const PollsWorkbench = workbench.define(import.meta.url, {
	polls: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(PollsStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/polls',
			title: '投票',
			icon: 'chart-bar',
			navigation: { label: '投票', group: { id: 'forum', label: '论坛' } },
			order: 128,
		},
	}),
})

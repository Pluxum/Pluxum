import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const ScheduleStatus = v.pipe(
	v.object({
		pendingPosts: count('待发布定时帖'),
		lockedCapsules: count('未解封时间胶囊'),
	}),
	f.formMeta({ title: '定时与时间胶囊' }),
)
export type ScheduleStatus = v.InferOutput<typeof ScheduleStatus>

export const ScheduleWorkbench = workbench.define(import.meta.url, {
	schedule: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(ScheduleStatus),
			tickNow: workbench.action({ label: '立即检查到期队列' }),
		},
		placement: {
			kind: 'route',
			path: '/forum/schedule',
			title: '定时与胶囊',
			icon: 'history',
			navigation: { label: '定时与胶囊', group: { id: 'forum', label: '论坛' } },
			order: 139,
		},
	}),
})

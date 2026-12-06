import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const PresenceStatus = v.pipe(
	v.object({
		activeThreads: count('活跃讨论帖'),
		onlineViewers: count('当前正在浏览'),
		activeTypers: count('正在回复人数'),
	}),
	f.formMeta({ title: '在场感状态' }),
)
export type PresenceStatus = v.InferOutput<typeof PresenceStatus>

export const PresenceWorkbench = workbench.define(import.meta.url, {
	presence: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(PresenceStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/presence',
			title: '在场感',
			icon: 'users',
			navigation: { label: '在场感', group: { id: 'forum-notify', label: '通知与触达' } },
			order: 132,
		},
	}),
})

import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const NotificationsStatus = v.pipe(
	v.object({
		excerptChars: v.pipe(v.number(), v.integer(), f.formMeta({ title: '回复摘要长度' })),
		total: v.pipe(v.number(), v.integer(), f.formMeta({ title: '通知总数' })),
		unread: v.pipe(v.number(), v.integer(), f.formMeta({ title: '未读通知数' })),
	}),
	f.formMeta({ title: '站内通知状态' }),
)
export type NotificationsStatus = v.InferOutput<typeof NotificationsStatus>

export const NotificationsWorkbench = workbench.define(import.meta.url, {
	notifications: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(NotificationsStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/notifications',
			title: '站内通知',
			icon: 'receipt',
			navigation: { label: '站内通知', group: { id: 'forum-notify', label: '通知与触达' } },
			order: 90,
		},
	}),
})

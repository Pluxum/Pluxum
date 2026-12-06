import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const DigestStatus = v.pipe(
	v.object({
		trackedUsers: count('已跟踪成员'),
		weeklySubscribed: count('订阅周报人数'),
	}),
	f.formMeta({ title: '离开回顾与周报' }),
)
export type DigestStatus = v.InferOutput<typeof DigestStatus>

export const DigestWorkbench = workbench.define(import.meta.url, {
	digest: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(DigestStatus),
			sendWeekly: workbench.action({
				label: '立即投递本周摘要邮件',
				confirm: '将立即向所有订阅周报的成员投递本周摘要邮件。继续吗？',
			}),
		},
		placement: {
			kind: 'route',
			path: '/forum/digest',
			title: '离开回顾',
			icon: 'receipt',
			navigation: { label: '离开回顾', group: { id: 'forum-notify', label: '通知与触达' } },
			order: 137,
		},
	}),
})

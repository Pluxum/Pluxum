import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const BountyStatus = v.pipe(
	v.object({
		openBounties: count('进行中的悬赏'),
		awardedBounties: count('已结赏主题数'),
		accounts: count('积分账户数'),
	}),
	f.formMeta({ title: '悬赏与积分' }),
)
export type BountyStatus = v.InferOutput<typeof BountyStatus>

export const BountyWorkbench = workbench.define(import.meta.url, {
	bounty: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(BountyStatus),
			refundExpired: workbench.action({ label: '立即退回过期悬赏' }),
		},
		placement: {
			kind: 'route',
			path: '/forum/bounty',
			title: '悬赏积分',
			icon: 'chart-bar',
			navigation: { label: '悬赏积分', group: { id: 'forum', label: '论坛' } },
			order: 143,
		},
	}),
})

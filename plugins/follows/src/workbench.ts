import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const FollowsStatus = v.pipe(
	v.object({
		userFollows: v.pipe(v.number(), v.integer(), f.formMeta({ title: '关注用户数' })),
		categoryFollows: v.pipe(v.number(), v.integer(), f.formMeta({ title: '关注版块数' })),
		mutedUsers: v.pipe(v.number(), v.integer(), f.formMeta({ title: '关闭关注通知的用户数' })),
	}),
	f.formMeta({ title: '关注状态' }),
)
export type FollowsStatus = v.InferOutput<typeof FollowsStatus>

export const FollowsWorkbench = workbench.define(import.meta.url, {
	follows: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(FollowsStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/follows',
			title: '关注',
			icon: 'users',
			navigation: { label: '关注', group: { id: 'forum-content', label: '内容与互动' } },
			order: 120,
		},
	}),
})

import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const ActivityPubStatus = v.pipe(
	v.object({
		enabled: v.pipe(v.boolean(), f.formMeta({ title: '联邦开关' })),
		followers: count('远程粉丝连接数'),
		following: count('关注远程账号数'),
		deliveries: count('投递记录数'),
	}),
	f.formMeta({ title: 'ActivityPub 联邦' }),
)
export type ActivityPubStatus = v.InferOutput<typeof ActivityPubStatus>

export const ActivityPubWorkbench = workbench.define(import.meta.url, {
	activitypub: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(ActivityPubStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/activitypub',
			title: 'ActivityPub',
			icon: 'api',
			navigation: { label: 'ActivityPub', group: { id: 'forum-infra', label: '集成与基础设施' } },
			order: 144,
		},
	}),
})

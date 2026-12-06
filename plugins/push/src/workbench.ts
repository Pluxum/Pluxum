import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const PushStatus = v.pipe(
	v.object({
		vapid: v.pipe(
			v.picklist(['ready', 'locked']),
			f.formMeta({ title: 'VAPID 密钥' }),
			f.picklistMeta({ labels: { ready: '已就绪', locked: 'Vault 未解锁' } }),
		),
		subject: v.pipe(v.string(), f.formMeta({ title: '推送联系地址' })),
		subscriptions: v.pipe(v.number(), v.integer(), f.formMeta({ title: '已订阅浏览器数' })),
		users: v.pipe(v.number(), v.integer(), f.formMeta({ title: '订阅用户数' })),
		sending: v.pipe(v.number(), v.integer(), f.formMeta({ title: '发送中' })),
	}),
	f.formMeta({ title: '浏览器推送状态' }),
)
export type PushStatus = v.InferOutput<typeof PushStatus>

export const PushWorkbench = workbench.define(import.meta.url, {
	push: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(PushStatus),
			reloadKeys: workbench.action({ label: '重新加载 VAPID 密钥' }),
		},
		placement: {
			kind: 'route',
			path: '/forum/push',
			title: '浏览器推送',
			icon: 'message-chatbot',
			navigation: { label: '浏览器推送', group: { id: 'forum-notify', label: '通知与触达' } },
			order: 110,
		},
	}),
})

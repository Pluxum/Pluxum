import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const AccountsStatus = v.pipe(
	v.object({
		registration: v.pipe(
			v.picklist(['open', 'closed']),
			f.formMeta({ title: '注册' }),
			f.picklistMeta({ labels: { open: '开放', closed: '关闭' } }),
		),
		accounts: v.pipe(v.number(), v.integer(), f.formMeta({ title: '账号数' })),
		unverified: v.pipe(v.number(), v.integer(), f.formMeta({ title: '待验证邮箱' })),
		verification: v.pipe(
			v.picklist(['on', 'no-mail', 'off']),
			f.formMeta({ title: '邮箱验证' }),
			f.picklistMeta({ labels: { on: '生效中', 'no-mail': '邮件不可用，暂不拦', off: '关闭' } }),
		),
		mail: v.pipe(
			v.picklist(['available', 'off']),
			f.formMeta({ title: '重设密码邮件' }),
			f.picklistMeta({ labels: { available: '可发送', off: '未配置邮件' } }),
		),
		publicOrigin: v.pipe(v.nullable(v.string()), f.formMeta({ title: '论坛公开地址' })),
	}),
	f.formMeta({ title: '账号状态' }),
)
export type AccountsStatus = v.InferOutput<typeof AccountsStatus>

const ResetLinkInput = v.object({
	email: v.pipe(
		v.string(),
		v.trim(),
		v.minLength(3),
		v.maxLength(254),
		f.formMeta({ title: '邮箱' }),
	),
})
export type ResetLinkInput = v.InferOutput<typeof ResetLinkInput>

export const AccountsWorkbench = workbench.define(import.meta.url, {
	accounts: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(AccountsStatus),
			resetLink: workbench.action({ label: '生成重设链接', input: ResetLinkInput }),
			markVerified: workbench.action({ label: '标记邮箱已验证', input: ResetLinkInput }),
		},
		placement: {
			kind: 'route',
			path: '/forum/accounts',
			title: '邮箱账号',
			icon: 'users',
			navigation: { label: '邮箱账号', group: { id: 'forum-core', label: '核心与治理' } },
			order: 40,
		},
	}),
})

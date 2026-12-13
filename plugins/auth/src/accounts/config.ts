import { z } from 'zod'

const count = (title: string, description: string, fallback: number) =>
	z.number().int().min(1).max(1000).default(fallback).meta({ title, description })

/** Pluxum Accounts' settings. A saved change applies to the next request. */
export const ForumAccountsConfig = z.object({
	enabled: z
		.boolean()
		.default(true)
		.meta({
			title: '启用邮箱密码账号',
			description:
				'关闭后禁止邮箱注册与登录，但保留已有账号自助管理；需确保 OIDC 与非本地管理员可用',
			'x-ui': { widget: 'switch' },
		}),
	registration: z
		.enum(['open', 'closed'])
		.default('open')
		.meta({
			title: '注册',
			description: '关闭后只有已有账号能登录',
			'x-ui': { control: 'select', enumLabels: { open: '开放', closed: '关闭' } },
		}),
	emailVerification: z
		.enum(['required', 'off'])
		.default('required')
		.meta({
			title: '邮箱验证',
			description: '新注册或改邮箱后要点邮件里的链接才能发帖、回帖和互动。邮件发不出时不拦。',
			'x-ui': { control: 'select', enumLabels: { required: '需要', off: '不需要' } },
		}),
	passwordMin: z.number().int().min(8).max(64).default(8).meta({ title: '密码最短长度' }),
	resetMinutes: z
		.number()
		.int()
		.min(10)
		.max(24 * 60)
		.default(60)
		.meta({ title: '重设链接有效期（分钟）' }),
	limits: z
		.object({
			loginsPerEmail: count('登录尝试 / 邮箱 / 15 分钟', '超过后这个邮箱要等一会儿才能再试。', 10),
			signupsPerAddress: count('注册 / IP / 小时', '按请求来源地址计。', 5),
			resetsPerEmail: count('重设邮件 / 邮箱 / 小时', '', 3),
		})
		.prefault({})
		.meta({ title: '登录与注册限频' }),
})

export type ForumAccountsConfig = z.infer<typeof ForumAccountsConfig>

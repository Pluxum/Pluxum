import { LOCALES } from '@pluxum/domain'
import { z } from 'zod'
import {
	DEFAULT_MAIL_LOCALE,
	defaultTemplatesFor,
	MAIL_LOCALES,
	validTemplate,
	type MailLocale,
} from './templates.ts'

const SITE_TOKEN = ['siteName'] as const
const TITLE_TOKENS = ['siteName', 'title'] as const
const BODY_TOKENS = ['siteName', 'title', 'body'] as const

export const MAIL_LOCALE_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
	LOCALES.map((locale) => [locale.id, locale.label]),
)

function templateField(
	label: string,
	fallback: string,
	placeholders: readonly string[],
	rows?: number,
) {
	const tokens = placeholders.map((name) => `{${name}}`).join('、')
	return z
		.string()
		.trim()
		.max(rows === undefined ? 240 : 4000)
		.refine((value) => validTemplate(value, placeholders), `可用占位符：${tokens}`)
		.default(fallback)
		.meta({
			title: label,
			description: `留空用默认。可用：${tokens}`,
			'x-ui':
				rows === undefined
					? { placeholder: fallback }
					: { widget: 'textarea', placeholder: fallback },
		})
}

function optionalTemplateField(
	label: string,
	fallback: string,
	placeholders: readonly string[],
	rows?: number,
) {
	const tokens = placeholders.map((name) => `{${name}}`).join('、')
	return z
		.string()
		.trim()
		.max(rows === undefined ? 240 : 4000)
		.refine((value) => validTemplate(value, placeholders), `可用占位符：${tokens}`)
		.optional()
		.meta({
			title: label,
			description: `留空用默认。可用：${tokens}`,
			'x-ui':
				rows === undefined
					? { placeholder: fallback }
					: { widget: 'textarea', placeholder: fallback },
		})
}

function templates(locale: MailLocale) {
	const defaults = defaultTemplatesFor(locale)
	return z
		.object({
			notificationSubject: templateField('通知主题', defaults.notificationSubject, TITLE_TOKENS),
			notificationBody: templateField('通知正文', defaults.notificationBody, BODY_TOKENS, 4),
			viewLabel: templateField('查看按钮', defaults.viewLabel, SITE_TOKEN),
			footer: templateField('通知页脚', defaults.footer, SITE_TOKEN, 2),
			settingsLabel: templateField('邮件设置链接', defaults.settingsLabel, SITE_TOKEN),
			unsubscribeLabel: templateField('退订链接', defaults.unsubscribeLabel, SITE_TOKEN),
			testSubject: templateField('测试邮件主题', defaults.testSubject, SITE_TOKEN),
			testBody: templateField('测试邮件正文', defaults.testBody, SITE_TOKEN, 3),
		})
		.prefault({})
		.meta({ title: MAIL_LOCALE_LABELS[locale] ?? locale })
}

function legacyTemplates(locale: MailLocale) {
	const defaults = defaultTemplatesFor(locale)
	return z
		.object({
			notificationSubject: optionalTemplateField(
				'通知主题',
				defaults.notificationSubject,
				TITLE_TOKENS,
			),
			notificationBody: optionalTemplateField(
				'通知正文',
				defaults.notificationBody,
				BODY_TOKENS,
				4,
			),
			viewLabel: optionalTemplateField('查看按钮', defaults.viewLabel, SITE_TOKEN),
			footer: optionalTemplateField('通知页脚', defaults.footer, SITE_TOKEN, 2),
			settingsLabel: optionalTemplateField('邮件设置链接', defaults.settingsLabel, SITE_TOKEN),
			unsubscribeLabel: optionalTemplateField('退订链接', defaults.unsubscribeLabel, SITE_TOKEN),
			testSubject: optionalTemplateField('测试邮件主题', defaults.testSubject, SITE_TOKEN),
			testBody: optionalTemplateField('测试邮件正文', defaults.testBody, SITE_TOKEN, 3),
		})
		.optional()
		.meta({ 'x-ui': { hidden: true } })
}

const templatesShape = Object.fromEntries(
	LOCALES.map((locale) => [locale.id, templates(locale.id)]),
)

/**
 * SMTP settings. The password is not configuration: it lives in this plugin's secret record
 * `smtp-password`.
 */
export const ForumMailConfig = z.object({
	enabled: z
		.boolean()
		.default(false)
		.meta({
			title: '发送邮件',
			'x-ui': { widget: 'switch' },
		}),
	host: z
		.string()
		.trim()
		.max(253)
		.default('')
		.meta({
			title: 'SMTP 服务器',
			'x-ui': { placeholder: 'smtp.example.com', secretTarget: 'smtp-password' },
		}),
	port: z.number().int().min(1).max(65_535).default(465).meta({
		title: '端口',
		description: '465 TLS / 587 STARTTLS',
	}),
	security: z
		.enum(['tls', 'starttls', 'none'])
		.default('tls')
		.meta({
			title: '加密方式',
			'x-ui': {
				enumLabels: {
					tls: 'TLS（连接即加密）',
					starttls: 'STARTTLS（连接后升级，必须成功）',
					none: '不加密（只用于本机中继）',
				},
			},
		}),
	username: z.string().trim().max(254).default('').meta({
		title: '用户名',
		description: '留空不登录',
	}),
	/**
	 * Declares the input only: the admin form stores what is typed as this plugin's secret of the
	 * same name (`smtp-password`).
	 */
	'smtp-password': z
		.string()
		.optional()
		.meta({
			title: 'SMTP 密码',
			description: '仅保存在服务端密钥存储中；留空保留已存密码',
			'x-ui': { widget: 'password' },
		}),
	fromAddress: z
		.string()
		.trim()
		.max(254)
		.default('')
		.meta({
			title: '发件地址',
			'x-ui': { placeholder: 'noreply@example.com' },
		}),
	fromName: z.string().trim().max(80).default('').meta({
		title: '发件人名称',
		description: '留空用站点名',
	}),
	defaultLocale: z
		.enum(MAIL_LOCALES)
		.default(DEFAULT_MAIL_LOCALE)
		.meta({
			title: '默认邮件语言',
			'x-ui': { enumLabels: MAIL_LOCALE_LABELS },
		}),
	templates: z.object(templatesShape).prefault({}).meta({ title: '邮件模板' }),
	// Legacy fields kept hidden so previously saved configs and callers continue to validate.
	templatesZhCN: legacyTemplates('zh-CN'),
	templatesEn: legacyTemplates('en'),
})
export type ForumMailConfig = z.infer<typeof ForumMailConfig>

/** Whether `config` names everything a send needs (the password is checked separately). */
export function isSendable(config: Readonly<ForumMailConfig>): boolean {
	return config.enabled && config.host !== '' && config.fromAddress !== ''
}

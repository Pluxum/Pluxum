import {
	DEFAULT_LOCALE,
	isNoticeKey,
	LOCALES,
	type ForumNotification,
	type LocaleId,
	type NoticeKey,
} from '@pluxum/domain'

/** The languages a mail is written in: exactly the interface languages. */
export const MAIL_LOCALES = [LOCALES[0].id, LOCALES[1].id] as const
export type MailLocale = LocaleId
export const DEFAULT_MAIL_LOCALE: MailLocale = DEFAULT_LOCALE

const TOKENS = /\{([^{}]*)\}/gu

type TemplateValues = { siteName: string; title?: string; body?: string }

export function validTemplate(template: string, allowed: readonly string[]): boolean {
	return (
		Array.from(template.matchAll(TOKENS)).every((match) => allowed.includes(match[1] ?? '')) &&
		!/[{}]/u.test(template.replaceAll(TOKENS, ''))
	)
}

export function renderTemplate(template: string, values: TemplateValues): string {
	// A single pass: braces in user content are not interpreted as template placeholders.
	return template
		.replaceAll(TOKENS, (_, key: string) => {
			switch (key) {
				case 'siteName':
					return values.siteName
				case 'title':
					return values.title ?? ''
				case 'body':
					return values.body ?? ''
				default:
					return ''
			}
		})
		.trim()
}

export type MailTemplates = Readonly<{
	notificationSubject: string
	notificationBody: string
	viewLabel: string
	footer: string
	settingsLabel: string
	testSubject: string
	testBody: string
}>

export const DEFAULT_TEMPLATES: Readonly<Record<MailLocale, MailTemplates>> = {
	'zh-CN': {
		notificationSubject: '{title}',
		notificationBody: '{title}\n\n{body}',
		viewLabel: '查看',
		footer: '不想再收到邮件？在论坛的个人资料页关闭邮件通知。',
		settingsLabel: '管理邮件通知',
		testSubject: '{siteName} 测试邮件',
		testBody: '这是一封测试邮件：{siteName} 的 SMTP 设置可以正常发信。',
	},
	en: {
		notificationSubject: '{title}',
		notificationBody: '{title}\n\n{body}',
		viewLabel: 'View',
		footer: 'Don’t want these emails? Turn off email notifications on your forum profile.',
		settingsLabel: 'Manage email notifications',
		testSubject: '{siteName} test email',
		testBody: 'This is a test email: the SMTP settings of {siteName} work.',
	},
}

const EN_TITLES: {
	[K in NoticeKey]: (params: Readonly<Record<string, string | number>>) => string
} = {
	'notice.reply.topic': (p) => `${p.actor} replied to your thread “${p.title}”`,
	'notice.reply.note': (p) => `${p.actor} replied to your note`,
	'notice.reply.in_topic': (p) => `${p.actor} replied to you in “${p.title}”`,
	'notice.reply.in_note': (p) => `${p.actor} replied to you in a note`,
	'notice.mention.in_topic': (p) => `${p.actor} mentioned you in “${p.title}”`,
	'notice.mention.in_note': (p) => `${p.actor} mentioned you in a note`,
	'notice.follow': (p) => `${p.actor} followed you`,
	'notice.accepted': (p) => `${p.actor} accepted your answer`,
	'notice.quoted': (p) => `${p.actor} reposted your post`,
	'notice.collection': (p) => `${p.actor} added to “${p.name}”`,
	'notice.message': (p) => `${p.actor} sent you a message`,
	'notice.annotated': (p) =>
		p.title ? `${p.actor} annotated your post in “${p.title}”` : `${p.actor} annotated your note`,
	'notice.forked': (p) => `${p.actor} forked “${p.title}” from your post`,
	'notice.capsule_unlocked': (p) =>
		p.title ? `Time capsule “${p.title}” unlocked` : 'A time capsule you follow unlocked',
	'notice.capsule_failed': (p) =>
		p.title ? `Time capsule “${p.title}” failed to unlock` : 'A time capsule failed to unlock',
	'notice.schedule_failed': (p) =>
		p.title
			? `Scheduled post “${p.title}” failed to publish`
			: 'A scheduled post failed to publish',
	'notice.bounty_awarded': (p) => `${p.actor} awarded you ${p.amount} pts bounty in “${p.title}”`,
	'notice.trust_upgraded': (p) => `Trust level upgraded to TL${p.level}`,
}

/** Single shared English title formatter for both mail and web push notifications. */
export function noticeTitleForLocale(
	notification: Pick<ForumNotification, 'title' | 'titleKey' | 'titleParams'>,
	locale: MailLocale,
): string {
	const { titleKey, titleParams } = notification
	if (locale === 'en' && isNoticeKey(titleKey)) {
		const params = titleParams ?? {}
		if (
			typeof params.actor === 'string' ||
			titleKey === 'notice.capsule_unlocked' ||
			titleKey === 'notice.capsule_failed' ||
			titleKey === 'notice.schedule_failed' ||
			titleKey === 'notice.trust_upgraded'
		) {
			return EN_TITLES[titleKey](params)
		}
	}
	return notification.title
}

export function mailNoticeTitle(notification: ForumNotification, locale: MailLocale): string {
	return noticeTitleForLocale(notification, locale)
}

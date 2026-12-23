import { escapeHtml, type ForumNotification } from '@pluxum/domain'
import {
	DEFAULT_MAIL_LOCALE,
	DEFAULT_TEMPLATES,
	mailNoticeTitle,
	renderTemplate,
	type MailLocale,
	type MailTemplates,
} from './templates.ts'

export { escapeHtml, normalizeEmail } from '@pluxum/domain'

/** A message ready for the transport: plain text plus an equivalent HTML part. */
export type MailMessage = Readonly<{
	to: string
	subject: string
	text: string
	html: string
	headers?: Readonly<Record<string, string>>
}>

/** Who the mail is from and where links point; taken from the plugin and site settings. */
export type MailSite = Readonly<{
	/** The site's name, from Pluxum Core's settings. */
	name: string
	/** Absolute origin of the public forum, or undefined when not configured (no links then). */
	url: string | undefined
}>

/** `a***@example.com`: enough to recognise one's own address, not to harvest it. */
export function maskEmail(email: string): string {
	const at = email.lastIndexOf('@')
	if (at < 1) return '***'
	return `${email[0]}***${email.slice(at)}`
}

/** Joins the site origin and a forum path; undefined without an origin or a forum path. */
export function linkTo(site: MailSite, path: string | undefined): string | undefined {
	if (
		site.url === undefined ||
		path === undefined ||
		!path.startsWith('/') ||
		path.startsWith('//')
	) {
		return undefined
	}
	return new URL(path, site.url).toString()
}

/** Subject lines stay on one line and within what mail clients show. */
function subjectOf(value: string): string {
	const single = value.replaceAll(/\s+/gu, ' ').trim()
	const chars = Array.from(single)
	return chars.length <= 120 ? single : `${chars.slice(0, 119).join('')}…`
}

function layout(site: MailSite, locale: MailLocale, body: string, footer = ''): string {
	const footerHtml =
		footer === '' ? '' : `<p style="margin:24px 0 0;color:#77756f;font-size:13px">${footer}</p>`
	return (
		`<!doctype html><html lang="${locale}"><body style="margin:0;padding:24px;background:#f6f6f4;` +
		"font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Noto Sans SC',sans-serif;" +
		'color:#1f1f1d;font-size:15px;line-height:1.6">' +
		'<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:8px;padding:24px 28px">' +
		`<p style="margin:0 0 20px;font-weight:600">${escapeHtml(site.name)}</p>` +
		body +
		footerHtml +
		'</div></body></html>'
	)
}

function bodyHtml(text: string): string {
	return `<p style="margin:0 0 16px">${escapeHtml(text).replaceAll(/\r\n?|\n/g, '<br>')}</p>`
}

/** The mail for one forum notification. Templates are plain text, even in the HTML part. */
export function notificationMail(
	to: string,
	notification: ForumNotification,
	site: MailSite,
	locale: MailLocale = DEFAULT_MAIL_LOCALE,
	templates: MailTemplates = DEFAULT_TEMPLATES[locale],
	unsubscribeUrl?: string,
): MailMessage {
	const link = linkTo(site, notification.path)
	const settings = linkTo(site, `/u/${notification.recipientId}`)
	const defaults = DEFAULT_TEMPLATES[locale]
	const values = {
		siteName: site.name,
		title: mailNoticeTitle(notification, locale),
		body: notification.body,
	}
	const render = (field: keyof MailTemplates) =>
		renderTemplate(templates[field] || defaults[field], values)
	const body = render('notificationBody')
	const view = render('viewLabel')
	const footer = render('footer')
	const settingsLabel = render('settingsLabel')
	const unsubLabel = locale === 'en' ? 'Unsubscribe' : '退订此类邮件'
	const text = [
		body,
		...(link ? [`${view}: ${link}`] : []),
		`—\n${site.name}`,
		footer,
		...(settings ? [`${settingsLabel}: ${settings}`] : []),
		...(unsubscribeUrl ? [`${unsubLabel}: ${unsubscribeUrl}`] : []),
	]
		.filter(Boolean)
		.join('\n\n')
	const button = link
		? `<p style="margin:0 0 16px"><a href="${escapeHtml(link)}" style="display:inline-block;padding:8px 16px;background:#1f1f1d;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(view)}</a></p>`
		: ''
	const settingsHtml = settings
		? `<br><a href="${escapeHtml(settings)}" style="color:#77756f">${escapeHtml(settingsLabel)}</a>`
		: ''
	const unsubHtml = unsubscribeUrl
		? `<br><a href="${escapeHtml(unsubscribeUrl)}" style="color:#77756f">${escapeHtml(unsubLabel)}</a>`
		: ''
	const headers = unsubscribeUrl
		? {
				'List-Unsubscribe': `<${unsubscribeUrl}>`,
				'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
			}
		: undefined
	return {
		to,
		subject: subjectOf(render('notificationSubject') || values.title || site.name),
		text,
		html: layout(
			site,
			locale,
			bodyHtml(body) + button,
			escapeHtml(footer) + settingsHtml + unsubHtml,
		),
		...(headers === undefined ? {} : { headers }),
	}
}

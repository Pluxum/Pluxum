import type { ForumApi } from '@pluxum/core'
import {
	escapeHtml,
	pickLocalizedFields,
	type ForumNotification,
	type ThemeId,
} from '@pluxum/domain'
import {
	DEFAULT_MAIL_LOCALE,
	defaultTemplatesFor,
	mailNoticeTitle,
	renderTemplate,
	type MailLocale,
	type MailTemplates,
} from './templates.ts'
import { MAIL_SCHEMES, MAIL_THEMES } from './theme.ts'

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
	/** The site's default theme, whose colours the mail wears. */
	theme: ThemeId
	/** Forum path of the brand mark, an image every mail client can draw. */
	logo: string
}>

/** Images mail clients show; an uploaded logo of another type (SVG) gives way to the default mark. */
const MAIL_IMAGES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif'])
const DEFAULT_LOGO = '/pwa-192.png'

export function mailSiteOf(
	forum: Pick<ForumApi, 'site' | 'brandAssetMeta'>,
	publicOrigin: string | null,
	locale?: string,
): MailSite {
	const site = forum.site()
	const { defaultTheme, brand } = site
	const name =
		locale === undefined
			? site.name
			: pickLocalizedFields(
					{ name: site.name, tagline: site.tagline, description: site.description },
					site.i18n,
					locale,
				).name
	const type = forum.brandAssetMeta('logo')?.type
	return {
		name,
		url: publicOrigin ?? undefined,
		theme: defaultTheme,
		logo:
			brand.logo !== null && type !== undefined && MAIL_IMAGES.has(type)
				? brand.logo
				: DEFAULT_LOGO,
	}
}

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
		path.startsWith('//') ||
		path.startsWith('/\\')
	) {
		return undefined
	}
	const origin = new URL(site.url).origin
	const resolved = new URL(path, site.url)
	return resolved.origin === origin ? resolved.toString() : undefined
}

/** Subject lines stay on one line and within what mail clients show. */
export function subjectOf(value: string): string {
	const single = value.replaceAll(/\s+/gu, ' ').trim()
	const chars = Array.from(single)
	return chars.length <= 120 ? single : `${chars.slice(0, 119).join('')}…`
}

const FONTS =
	"'IBM Plex Sans','Noto Sans SC',-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif"

/**
 * The page every HTML mail sits on, drawn like the forum: the brand mark and name, one square panel
 * holding `body`, and `footer` in small print under it. Both are HTML; the panel has no padding of
 * its own. Tables and inline styles, because that is what mail clients agree on.
 */
export function layout(site: MailSite, locale: MailLocale, body: string, footer = ''): string {
	const colours = MAIL_THEMES[site.theme]
	const scheme = MAIL_SCHEMES[site.theme]
	const logo = linkTo(site, site.logo)
	// The default mark is a disc on the forum; an uploaded logo keeps its own shape.
	const round = site.logo === DEFAULT_LOGO ? ';border-radius:14px' : ''
	const mark = logo
		? `<td style="padding-right:8px"><img src="${escapeHtml(logo)}" width="28" height="28" alt="" style="display:block;border:0${round}"></td>`
		: ''
	return (
		`<!doctype html><html lang="${locale}"><head><meta charset="utf-8">` +
		'<meta name="viewport" content="width=device-width">' +
		`<meta name="color-scheme" content="${scheme}"><meta name="supported-color-schemes" content="${scheme}">` +
		`</head><body style="margin:0;padding:0;background:${colours.page}">` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${colours.page}" style="background:${colours.page}"><tr><td align="center" style="padding:24px 12px">` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;text-align:left;font-family:${FONTS};font-size:14px;line-height:1.6;color:${colours.text}">` +
		`<tr><td style="padding:0 4px 16px"><table role="presentation" cellpadding="0" cellspacing="0"><tr>${mark}` +
		`<td style="font-size:16px;font-weight:700;color:${colours.strong}">${escapeHtml(site.name)}</td></tr></table></td></tr>` +
		`<tr><td bgcolor="${colours.panel}" style="background:${colours.panel};border-radius:2px">${body}</td></tr>` +
		(footer === ''
			? ''
			: `<tr><td style="padding:16px 4px 0;font-size:12px;color:${colours.faint}">${footer}</td></tr>`) +
		'</table></td></tr></table></body></html>'
	)
}

/** The forum's primary button. */
export function buttonHtml(site: MailSite, href: string, label: string): string {
	const { accent, page } = MAIL_THEMES[site.theme]
	return `<a href="${escapeHtml(href)}" style="display:inline-block;padding:6px 16px;background:${accent};color:${page};border-radius:2px;font-weight:700;text-decoration:none">${escapeHtml(label)}</a>`
}

/** Small links in the footer, one after the other. */
export function footerLinks(
	site: MailSite,
	links: ReadonlyArray<Readonly<{ href: string | null | undefined; label: string }>>,
): string {
	const { weak } = MAIL_THEMES[site.theme]
	return links
		.flatMap(({ href, label }) =>
			href
				? [
						`<a href="${escapeHtml(href)}" style="margin-right:12px;color:${weak}">${escapeHtml(label)}</a>`,
					]
				: [],
		)
		.join('')
}

/** Plain text inside the panel, its line breaks kept and its web addresses clickable. */
export function textPanel(site: MailSite, text: string, action = ''): string {
	const { accent } = MAIL_THEMES[site.theme]
	const html = escapeHtml(text)
		.replaceAll(
			/https?:\/\/(?:(?!&(?:lt|gt|quot|#39);)[\w\-.~:/?#[\]@!$&*+,;=%])+(?<![.,;:!?])/g,
			(url) => `<a href="${url}" style="color:${accent};word-break:break-all">${url}</a>`,
		)
		.replaceAll(/\r\n?|\n/g, '<br>')
	return (
		`<div style="padding:20px"><p style="margin:0">${html}</p>` +
		(action === '' ? '' : `<p style="margin:16px 0 0">${action}</p>`) +
		'</div>'
	)
}

/** The mail for one forum notification. Templates are plain text, even in the HTML part. */
export function notificationMail(
	to: string,
	notification: ForumNotification,
	site: MailSite,
	locale: MailLocale = DEFAULT_MAIL_LOCALE,
	templates: MailTemplates = defaultTemplatesFor(locale),
	unsubscribeUrl?: string,
): MailMessage {
	const link = linkTo(site, notification.path)
	const settings = linkTo(site, '/settings')
	const defaults = defaultTemplatesFor(locale)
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
	const unsubLabel = render('unsubscribeLabel')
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
			textPanel(site, body, link ? buttonHtml(site, link, view) : ''),
			`${escapeHtml(footer)}<br>${footerLinks(site, [
				{ href: settings, label: settingsLabel },
				{ href: unsubscribeUrl, label: unsubLabel },
			])}`,
		),
		...(headers === undefined ? {} : { headers }),
	}
}

import {
	avatarUrlOf,
	DEFAULT_LOCALE,
	defaultAvatarUrlOf,
	escapeHtml,
	localeFallbackChain,
	localeMeta,
	pickLocalizedFields,
} from '@pluxum/domain'
import {
	buttonHtml,
	footerLinks,
	layout,
	linkTo,
	subjectOf,
	type MailMessage,
	type MailSite,
} from '../mail/compose.ts'
import { MAIL_THEMES } from '../mail/theme.ts'
import type { MailLocale } from '../mail/templates.ts'
import type { Recap, RecapItem } from './recap.ts'

type Words = Readonly<{
	subject: (first: RecapItem, title: string, involved: boolean, others: number) => string
	heading: string
	since: (date: string) => string
	involved: string
	highlights: string
	started: string
	replies: (count: number) => string
	direct: (count: number) => string
	people: (count: number) => string
	/** Between the facts of one thread in the plain-text part, which has no layout to do it. */
	factSeparator: string
	untitled: string
	says: (name: string, excerpt: string) => string
	open: string
	why: (days: number) => string
	settings: string
	unsubscribe: string
}>

const WORDS: Partial<Record<string, Words>> & Record<'zh-CN' | 'en', Words> = {
	'zh-CN': {
		subject: (first, title, involved, others) =>
			(involved ? `「${title}」有 ${first.newReplies} 条新回复` : title) +
			(others > 0 ? `，还有 ${others} 个话题` : ''),
		heading: '你离开期间',
		since: (date) => `${date}以来`,
		involved: '你参与的话题',
		highlights: '值得一看',
		started: '新话题',
		replies: (count) => `${count} 条新回复`,
		direct: (count) => `${count} 条回复你`,
		people: (count) => `${count} 人参与`,
		factSeparator: '，',
		untitled: '动态',
		says: (name, excerpt) => `${name}：${excerpt}`,
		open: '打开论坛',
		why: (days) => `离开超过 ${days} 天且有新内容时，才会收到这封邮件。`,
		settings: '邮件设置',
		unsubscribe: '退订摘要邮件',
	},
	en: {
		subject: (first, title, involved, others) =>
			(involved
				? `${first.newReplies} new ${first.newReplies === 1 ? 'reply' : 'replies'} in “${title}”`
				: title) +
			(others > 0 ? `, and ${others} more ${others === 1 ? 'thread' : 'threads'}` : ''),
		heading: 'While you were away',
		since: (date) => `Since ${date}`,
		involved: 'Threads you are in',
		highlights: 'Worth a look',
		started: 'New thread',
		replies: (count) => `${count} new ${count === 1 ? 'reply' : 'replies'}`,
		direct: (count) => `${count} to you`,
		people: (count) => `${count} ${count === 1 ? 'person' : 'people'}`,
		factSeparator: ', ',
		untitled: 'Note',
		says: (name, excerpt) => `${name}: ${excerpt}`,
		open: 'Open the forum',
		why: (days) =>
			`You get this email only after ${days} ${days === 1 ? 'day' : 'days'} away, and only when there is something new.`,
		settings: 'Email settings',
		unsubscribe: 'Unsubscribe from digests',
	},
}

/** What stands in for a picture there is no link to. */
function monogramOf(name: string): string {
	return Array.from(name.trim())[0]?.toUpperCase() ?? '?'
}

function wordsFor(locale: string): Words {
	for (const candidate of localeFallbackChain(locale)) {
		const found = WORDS[candidate]
		if (found !== undefined) return found
	}
	return WORDS[DEFAULT_LOCALE]
}

/** The digest mail for one member: the same recap as the card on the home page, with more room. */
export function digestMail(
	input: Readonly<{
		to: string
		userId: string
		recap: Recap
		since: Date
		awayDays: number
		site: MailSite
		locale: MailLocale
		timeZone: string
		unsubscribeUrl: string | null
	}>,
): MailMessage {
	const { recap, site, locale, unsubscribeUrl } = input
	const words = wordsFor(locale)
	const categoryNameOf = (item: RecapItem) =>
		pickLocalizedFields({ name: item.category.name, description: '' }, item.category.i18n, locale)
			.name
	const titleOf = (item: RecapItem) => item.title || words.untitled
	const hrefOf = (item: RecapItem) =>
		linkTo(
			site,
			item.firstFloor > 1 ? `/t/${item.threadRef}/${item.firstFloor}` : `/t/${item.threadRef}`,
		)
	const metaOf = (item: RecapItem) =>
		[
			categoryNameOf(item),
			item.started ? words.started : '',
			item.newReplies > 0 ? words.replies(item.newReplies) : '',
			item.directReplies > 0 ? words.direct(item.directReplies) : '',
			item.people > 1 ? words.people(item.people) : '',
		]
			.filter(Boolean)
			.join(words.factSeparator)
	const sections = [
		{ heading: words.involved, items: recap.involved },
		{ heading: words.highlights, items: recap.highlights },
	].filter((section) => section.items.length > 0)

	const date = new Intl.DateTimeFormat(localeMeta(locale).intlTag, {
		timeZone: input.timeZone,
		month: 'long',
		day: 'numeric',
	}).format(input.since)
	const since = words.since(date)
	const why = words.why(input.awayDays)
	const home = linkTo(site, '/')
	const settings = linkTo(site, '/settings')

	const text = [
		`${words.heading}\n${since}`,
		...sections.map(({ heading, items }) =>
			[
				`【${heading}】`,
				...items.map((item) =>
					[
						titleOf(item),
						metaOf(item),
						item.excerpt === '' ? '' : words.says(item.speaker.displayName, item.excerpt),
						hrefOf(item) ?? '',
					]
						.filter(Boolean)
						.join('\n'),
				),
			].join('\n\n'),
		),
		`—\n${site.name}`,
		why,
		...(settings ? [`${words.settings}: ${settings}`] : []),
		...(unsubscribeUrl ? [`${words.unsubscribe}: ${unsubscribeUrl}`] : []),
	].join('\n\n')

	const colours = MAIL_THEMES[site.theme]
	const line = `border-top:1px solid ${colours.line}`
	const avatarHtml = (user: RecapItem['speaker']) => {
		const path = avatarUrlOf(user) ?? defaultAvatarUrlOf(user)
		const src = path === undefined ? null : linkTo(site, path)
		return (
			`<div style="width:26px;height:26px;border:1px solid ${colours.line};border-radius:2px;background:${colours.control};color:${colours.strong};font-weight:700;line-height:26px;text-align:center;overflow:hidden">` +
			(src
				? `<img src="${escapeHtml(src)}" width="26" height="26" alt="" style="display:block;border:0;object-fit:cover">`
				: escapeHtml(monogramOf(user.displayName))) +
			'</div>'
		)
	}
	const itemHtml = (item: RecapItem) => {
		const href = hrefOf(item)
		const title = escapeHtml(titleOf(item))
		const name = item.speaker.displayName
		const says = item.excerpt === '' ? name : words.says(name, item.excerpt)
		const count =
			item.directReplies > 0
				? `<strong style="color:${colours.accent}">${escapeHtml(words.direct(item.directReplies))}</strong>`
				: escapeHtml(item.newReplies > 0 ? words.replies(item.newReplies) : words.started)
		return (
			'<tr><td valign="top" width="28" style="padding:10px 0 10px 16px">' +
			`${avatarHtml(item.speaker)}</td>` +
			'<td valign="top" style="padding:8px 12px">' +
			`<div style="font-weight:700;color:${colours.strong}">${
				href
					? `<a href="${escapeHtml(href)}" style="color:${colours.strong};text-decoration:none">${title}</a>`
					: title
			}</div>` +
			`<div style="font-size:13px;color:${colours.weak}">${escapeHtml(says)}</div></td>` +
			`<td valign="top" align="right" style="padding:8px 16px 8px 0;font-size:13px;white-space:nowrap;color:${colours.text}">${count}` +
			`<div style="color:${colours.faint}">${escapeHtml(categoryNameOf(item))}</div></td></tr>`
		)
	}
	const table = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0">'
	const body =
		`<div style="padding:10px 16px"><strong style="font-size:15px;color:${colours.strong}">${escapeHtml(words.heading)}</strong>` +
		`<span style="margin-left:12px;font-size:13px;color:${colours.faint}">${escapeHtml(since)}</span></div>` +
		sections
			.map(
				({ heading, items }) =>
					`<div style="${line};padding-bottom:6px"><div style="padding:10px 16px 2px;font-size:13px;font-weight:700;color:${colours.weak}">${escapeHtml(heading)}</div>` +
					`${table}${items.map(itemHtml).join('')}</table></div>`,
			)
			.join('') +
		(home
			? `<div style="${line};padding:14px 16px">${buttonHtml(site, home, words.open)}</div>`
			: '')
	const footer = `${escapeHtml(why)}<br>${footerLinks(site, [
		{ href: settings, label: words.settings },
		{ href: unsubscribeUrl, label: words.unsubscribe },
	])}`

	const first = recap.involved[0] ?? recap.highlights[0]
	const others = recap.involved.length + recap.highlights.length - 1
	return {
		to: input.to,
		subject: subjectOf(
			first ? words.subject(first, titleOf(first), recap.involved.length > 0, others) : site.name,
		),
		text,
		html: layout(site, locale, body, footer),
		...(unsubscribeUrl
			? {
					headers: {
						'List-Unsubscribe': `<${unsubscribeUrl}>`,
						'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
					},
				}
			: {}),
	}
}

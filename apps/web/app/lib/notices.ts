import type { I18n } from '@lingui/core'
import { select, t } from '@lingui/core/macro'
import {
	isLocalizedMap,
	isLocalizedStrings,
	isNoticeKey,
	isRecord,
	pickLocalizedFields,
	pickLocalizedString,
	PLACEHOLDER_KINDS,
	type NoticeKey,
	type NoticeParams,
} from '@pluxum/domain'

// Notification titles and stand-in users, worded in the visitor's language. The API sends the
// finished Chinese text beside a key and its params (`@pluxum/domain` notices); a key this build
// does not know keeps the Chinese. tests/notices.test.ts keeps the Chinese here equal to the API's.

type Params = NoticeParams | undefined

const text = (params: Params, name: string): string => {
	const value = params?.[name]
	return typeof value === 'string' ? value : ''
}

const TEXT: Readonly<Record<NoticeKey, (i18n: I18n, params: Params) => string>> = {
	'notice.reply.topic': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return t(i18n)`${actor} 回复了你的主题《${title}》`
	},
	'notice.reply.note': (i18n, params) => {
		const actor = text(params, 'actor')
		return t(i18n)`${actor} 回复了你的动态`
	},
	'notice.reply.in_topic': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return t(i18n)`${actor} 在《${title}》中回复了你`
	},
	'notice.reply.in_note': (i18n, params) => {
		const actor = text(params, 'actor')
		return t(i18n)`${actor} 在动态中回复了你`
	},
	'notice.mention.in_topic': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return t(i18n)`${actor} 在《${title}》中提到了你`
	},
	'notice.mention.in_note': (i18n, params) => {
		const actor = text(params, 'actor')
		return t(i18n)`${actor} 在动态中提到了你`
	},
	'notice.follow': (i18n, params) => {
		const actor = text(params, 'actor')
		return t(i18n)`${actor} 关注了你`
	},
	'notice.accepted': (i18n, params) => {
		const actor = text(params, 'actor')
		return t(i18n)`${actor} 采纳了你的回答`
	},
	'notice.quoted': (i18n, params) => {
		const actor = text(params, 'actor')
		return t(i18n)`${actor} 转发了你的帖子`
	},
	'notice.collection': (i18n, params) => {
		const actor = text(params, 'actor')
		const name = text(params, 'name')
		return t(i18n)`${actor} 的收藏夹「${name}」有新内容`
	},
	'notice.message': (i18n, params) => {
		const actor = text(params, 'actor')
		return t(i18n)`${actor} 给你发了私信`
	},
	'notice.annotated': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return title
			? t(i18n)`${actor} 批注了你在《${title}》中的帖子`
			: t(i18n)`${actor} 批注了你的动态`
	},
	'notice.forked': (i18n, params) => {
		const actor = text(params, 'actor')
		const title = text(params, 'title')
		return t(i18n)`${actor} 从你的回复分叉出了新主题《${title}》`
	},
	'notice.capsule_unlocked': (i18n, params) => {
		const title = text(params, 'title')
		return title ? t(i18n)`时间胶囊《${title}》已解锁` : t(i18n)`你关注的时间胶囊已解锁`
	},
	'notice.bounty_awarded': (i18n, params) => {
		const actor = text(params, 'actor')
		const amount = typeof params?.amount === 'number' ? params.amount : 0
		const title = text(params, 'title')
		return t(i18n)`${actor} 采纳了你在《${title}》中的回答，获得 ${amount} 积分悬赏`
	},
	'notice.trust_upgraded': (i18n, params) => {
		const level = typeof params?.level === 'number' ? params.level : 0
		return t(i18n)`你的信任等级已提升至 TL${level}`
	},
	'notice.capsule_failed': (i18n, params) => {
		const title = text(params, 'title')
		return title
			? t(i18n)`时间胶囊《${title}》解锁失败，可在帖子下取回原文`
			: t(i18n)`你的时间胶囊解锁失败，可在帖子下取回原文`
	},
	'notice.schedule_failed': (i18n, params) => {
		const title = text(params, 'title')
		return title ? t(i18n)`定时发布《${title}》失败` : t(i18n)`你的定时内容发布失败`
	},
}

/** A notification title in the visitor's language, or the API's Chinese one. */
function noticeTitle(
	i18n: I18n,
	notice: Readonly<{ title: string; titleKey?: unknown; titleParams?: NoticeParams | null }>,
): string {
	const key = notice.titleKey
	return isNoticeKey(key) ? TEXT[key](i18n, notice.titleParams ?? undefined) : notice.title
}

/** The name of a stand-in user (one the API could not look up). */
function placeholderName(i18n: I18n, kind: 'unknown' | 'member'): string {
	return t(i18n)`${select(kind, { unknown: '未知用户', member: '论坛成员', other: '未知用户' })}`
}

function isParams(value: unknown): value is NoticeParams {
	return (
		isRecord(value) &&
		Object.values(value).every((v) => typeof v === 'string' || typeof v === 'number')
	)
}

function projectFooter(locale: string, footer: Record<string, unknown>): void {
	const groups = footer.groups
	if (Array.isArray(groups)) {
		for (const group of groups) {
			if (!isRecord(group)) continue
			if (typeof group.title === 'string' && isLocalizedStrings(group.titleI18n)) {
				group.title = pickLocalizedString(group.titleI18n, locale, group.title) ?? group.title
			}
			if (Array.isArray(group.links)) {
				for (const link of group.links) {
					if (
						isRecord(link) &&
						typeof link.label === 'string' &&
						isLocalizedStrings(link.labelI18n)
					) {
						link.label = pickLocalizedString(link.labelI18n, locale, link.label) ?? link.label
					}
				}
			}
		}
	}
	const icons = footer.icons
	if (Array.isArray(icons)) {
		for (const icon of icons) {
			if (isRecord(icon) && typeof icon.label === 'string' && isLocalizedStrings(icon.labelI18n)) {
				icon.label = pickLocalizedString(icon.labelI18n, locale, icon.label) ?? icon.label
			}
		}
	}
	const notes = footer.notes
	const notesI18n = footer.notesI18n
	if (Array.isArray(notes) && isRecord(notesI18n)) {
		const map: Record<string, readonly unknown[]> = {}
		for (const [key, list] of Object.entries(notesI18n)) {
			if (Array.isArray(list)) map[key] = list
		}
		footer.notes = notes.map((note, index) => {
			if (typeof note !== 'string') return note
			const perIndex: Record<string, string> = {}
			for (const [key, list] of Object.entries(map)) {
				const value = list[index]
				if (typeof value === 'string' && value.trim() !== '') perIndex[key] = value
			}
			return pickLocalizedString(perIndex, locale, note) ?? note
		})
	}
}

function projectContentFields(locale: string, body: Record<string, unknown>): void {
	// Category / CategorySummary
	if (typeof body.slug === 'string' && typeof body.name === 'string' && isLocalizedMap(body.i18n)) {
		const base =
			typeof body.description === 'string'
				? { name: body.name, description: body.description }
				: { name: body.name, description: '' }
		const projected = pickLocalizedFields(base, body.i18n, locale)
		body.name = projected.name
		if (typeof body.description === 'string') body.description = projected.description
	}
	// Role
	if (
		typeof body.id === 'string' &&
		typeof body.weight === 'number' &&
		typeof body.name === 'string' &&
		isLocalizedMap(body.i18n)
	) {
		const base =
			typeof body.description === 'string'
				? { name: body.name, description: body.description }
				: { name: body.name, description: '' }
		const projected = pickLocalizedFields(base, body.i18n, locale)
		body.name = projected.name
		if (typeof body.description === 'string') body.description = projected.description
	}
	// Site
	if (
		typeof body.name === 'string' &&
		typeof body.tagline === 'string' &&
		typeof body.description === 'string' &&
		typeof body.defaultTheme === 'string' &&
		isLocalizedMap(body.i18n)
	) {
		const projected = pickLocalizedFields(
			{ name: body.name, tagline: body.tagline, description: body.description },
			body.i18n,
			locale,
		)
		body.name = projected.name
		body.tagline = projected.tagline
		body.description = projected.description
	}
	// Footer
	if (Array.isArray(body.groups) && Array.isArray(body.icons) && Array.isArray(body.notes)) {
		projectFooter(locale, body)
	}
	// Meta.auth.providerLabel
	if ('providerLabel' in body && isLocalizedStrings(body.providerLabelI18n)) {
		const fallback = typeof body.providerLabel === 'string' ? body.providerLabel : undefined
		body.providerLabel = pickLocalizedString(body.providerLabelI18n, locale, fallback) ?? null
	}
}

/**
 * Words notification titles, stand-in users, and (when `projectContent` is true) configurable
 * content overrides (`i18n` maps on categories, roles, site, footer, auth button) in the visitor's
 * language, in place. Admin API callers pass `projectContent: false` so forms edit base columns.
 */
export function localizeBody(
	i18n: I18n,
	body: unknown,
	options: Readonly<{ projectContent?: boolean }> = {},
): void {
	if (Array.isArray(body)) {
		for (const entry of body) localizeBody(i18n, entry, options)
		return
	}
	if (!isRecord(body)) return
	if (typeof body.title === 'string' && isNoticeKey(body.titleKey)) {
		body.title = noticeTitle(i18n, {
			title: body.title,
			titleKey: body.titleKey,
			titleParams: isParams(body.titleParams) ? body.titleParams : null,
		})
	}
	const marker: unknown = isRecord(body.ext) ? body.ext.placeholder : undefined
	const kind = PLACEHOLDER_KINDS.find((known) => known === marker)
	if (kind !== undefined && typeof body.displayName === 'string') {
		body.displayName = placeholderName(i18n, kind)
	}
	if (options.projectContent === true) {
		projectContentFields(i18n.locale, body)
	}
	for (const value of Object.values(body)) localizeBody(i18n, value, options)
}

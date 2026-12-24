import type { ExtensionData, NotificationDto } from './dto.ts'
import type { ErrorParams } from './errors.ts'

// Texts the backend writes about people and events, as data. A notification stores a `key` and
// its `params` beside the finished Chinese `title`, and a user the backend cannot look up is a
// placeholder with a marker in `ext`. The web app words both in the visitor's language
// (apps/web/app/lib/notices.ts); the Chinese stays as the fallback for other clients.

/** Every notification title key and its parameters. */
export type NoticeSpecs = {
	'notice.reply.topic': { actor: string; title: string }
	'notice.reply.note': { actor: string }
	'notice.reply.in_topic': { actor: string; title: string }
	'notice.reply.in_note': { actor: string }
	'notice.mention.in_topic': { actor: string; title: string }
	'notice.mention.in_note': { actor: string }
	'notice.follow': { actor: string }
	'notice.accepted': { actor: string }
	'notice.quoted': { actor: string }
	'notice.collection': { actor: string; name: string }
	'notice.message': { actor: string }
	'notice.annotated': { actor: string; title: string }
	'notice.forked': { actor: string; title: string }
	'notice.capsule_unlocked': { title: string }
	'notice.bounty_awarded': { actor: string; amount: number; title: string }
	'notice.trust_upgraded': { level: number }
	'notice.capsule_failed': { title: string }
	'notice.schedule_failed': { title: string }
}
export type NoticeKey = keyof NoticeSpecs
export type NoticeParams = ErrorParams

type Texts = { [K in NoticeKey]: (params: NoticeSpecs[K]) => string }

/** The Chinese title of every key. */
export const NOTICE_TEXT: Texts = {
	'notice.reply.topic': ({ actor, title }) => `${actor} 回复了你的主题《${title}》`,
	'notice.reply.note': ({ actor }) => `${actor} 回复了你的动态`,
	'notice.reply.in_topic': ({ actor, title }) => `${actor} 在《${title}》中回复了你`,
	'notice.reply.in_note': ({ actor }) => `${actor} 在动态中回复了你`,
	'notice.mention.in_topic': ({ actor, title }) => `${actor} 在《${title}》中提到了你`,
	'notice.mention.in_note': ({ actor }) => `${actor} 在动态中提到了你`,
	'notice.follow': ({ actor }) => `${actor} 关注了你`,
	'notice.accepted': ({ actor }) => `${actor} 采纳了你的回答`,
	'notice.quoted': ({ actor }) => `${actor} 转发了你的帖子`,
	'notice.collection': ({ actor, name }) => `${actor} 的收藏夹「${name}」有新内容`,
	'notice.message': ({ actor }) => `${actor} 给你发了私信`,
	'notice.annotated': ({ actor, title }) =>
		title ? `${actor} 批注了你在《${title}》中的帖子` : `${actor} 批注了你的动态`,
	'notice.forked': ({ actor, title }) => `${actor} 从你的回复分叉出了新主题《${title}》`,
	'notice.capsule_unlocked': ({ title }) =>
		title ? `时间胶囊《${title}》已解锁` : '你关注的时间胶囊已解锁',
	'notice.bounty_awarded': ({ actor, amount, title }) =>
		`${actor} 采纳了你在《${title}》中的回答，获得 ${amount} 积分悬赏`,
	'notice.trust_upgraded': ({ level }) => `你的信任等级已提升至 TL${level}`,
	'notice.capsule_failed': ({ title }) =>
		title
			? `时间胶囊《${title}》解锁失败，可在帖子下取回原文`
			: '你的时间胶囊解锁失败，可在帖子下取回原文',
	'notice.schedule_failed': ({ title }) =>
		title ? `定时发布《${title}》失败` : '你的定时内容发布失败',
}

/** A notification title: its key, parameters and Chinese text. */
export type NoticeDetail = Readonly<{ key: NoticeKey; params: NoticeParams; title: string }>

export function noticeDetail<K extends NoticeKey>(key: K, params: NoticeSpecs[K]): NoticeDetail {
	const text: (params: NoticeSpecs[K]) => string = NOTICE_TEXT[key]
	return { key, params, title: text(params) }
}

/** Formats a `NoticeDetail` into the `{ title, titleKey, titleParams }` payload expected by notifications. */
export function noticeFields(
	detail: NoticeDetail,
): Readonly<{ title: string; titleKey: NoticeKey; titleParams: NoticeParams }> {
	return { title: detail.title, titleKey: detail.key, titleParams: detail.params }
}

/**
 * A stored title without its actor's name, for when they went anonymous or their account is gone:
 * worded again from its key, or, for a title without one, with the name replaced.
 */
export function renameNoticeActor(
	notice: Readonly<{ title: string; titleKey: string | null; titleParams: NoticeParams | null }>,
	name: string,
): Readonly<{ title: string; titleParams: NoticeParams | null }> {
	const before = notice.titleParams?.actor
	if (typeof before !== 'string') return notice
	const titleParams = { ...notice.titleParams, actor: name }
	if (!isNoticeKey(notice.titleKey)) {
		return { title: notice.title.replaceAll(before, name), titleParams }
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the parameters were written for this very key.
	const text = NOTICE_TEXT[notice.titleKey] as (params: NoticeParams) => string
	return { title: text(titleParams), titleParams }
}

export function isNoticeKey(value: unknown): value is NoticeKey {
	return typeof value === 'string' && Object.hasOwn(NOTICE_TEXT, value)
}

/** The kinds of stand-in user: someone who cannot be looked up, or a member whose name is unknown. */
export const PLACEHOLDER_KINDS = ['unknown', 'member'] as const
export type PlaceholderKind = (typeof PLACEHOLDER_KINDS)[number]

const PLACEHOLDER_NAME: Readonly<Record<PlaceholderKind, string>> = {
	unknown: '未知用户',
	member: '论坛成员',
}

/** A user the backend cannot look up. `ext.placeholder` lets a client name it in its language. */
export function placeholderUser(
	id: string,
	kind: PlaceholderKind = 'unknown',
): Readonly<{ id: string; handle: string; displayName: string; ext: ExtensionData }> {
	return { id, handle: id, displayName: PLACEHOLDER_NAME[kind], ext: { placeholder: kind } }
}

export type NotificationTargetKind = 'post' | 'profile' | 'message' | 'collection' | 'other'

/** Resolves a safe internal destination link for a notification item. */
export function resolveNotificationHref(
	item: Pick<NotificationDto, 'path' | 'threadId' | 'postId'>,
): string | null {
	if (
		item.path !== null &&
		item.path !== '/' &&
		item.path.startsWith('/') &&
		!item.path.startsWith('//')
	) {
		return item.path
	}
	if (item.threadId !== null) {
		return item.postId !== null ? `/t/${item.threadId}/${item.postId}` : `/t/${item.threadId}`
	}
	return null
}

/** Classifies a resolved internal notification path so the UI can label the action accurately. */
export function classifyNotificationTarget(href: string): NotificationTargetKind {
	const pathname = href.split(/[?#]/, 1)[0] ?? href
	if (/^\/t(?:\/|$)/.test(pathname) || /^\/c\/[^/]+\/t(?:\/|$)/.test(pathname)) {
		return 'post'
	}
	if (/^\/u(?:\/|$)/.test(pathname)) {
		return 'profile'
	}
	if (/^\/messages(?:\/|$)/.test(pathname)) {
		return 'message'
	}
	if (/^\/collections(?:\/|$)/.test(pathname)) {
		return 'collection'
	}
	return 'other'
}

/** The count on an unread badge: nothing for none, `99+` past two digits. */
export function formatUnreadBadge(count: number): string | null {
	if (!Number.isFinite(count) || count <= 0) return null
	return count > 99 ? '99+' : String(Math.floor(count))
}

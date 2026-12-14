import type { NotificationDto } from '@pluxum/domain'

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

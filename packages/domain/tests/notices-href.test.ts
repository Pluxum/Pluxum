import { describe, expect, it } from 'vitest'

import {
	classifyNotificationTarget,
	formatUnreadBadge,
	resolveNotificationHref,
} from '@pluxum/domain'

describe('notification links', () => {
	it('resolves safe internal notification paths and falls back to thread/post links', () => {
		expect(
			resolveNotificationHref({
				path: '/t/thread-1#post-2',
				threadId: 'thread-1',
				postId: 'post-2',
			}),
		).toBe('/t/thread-1#post-2')
		// Rejects protocol-relative or external URLs in `path` and falls back to threadId/postId.
		expect(
			resolveNotificationHref({
				path: '//evil.example/phish',
				threadId: 'thread-1',
				postId: '2',
			}),
		).toBe('/t/thread-1/2')
		expect(
			resolveNotificationHref({
				path: 'https://evil.example/phish',
				threadId: 'thread-1',
				postId: null,
			}),
		).toBe('/t/thread-1')
		// Bare root path has no specific target: fall back to threadId if present, else null.
		expect(
			resolveNotificationHref({
				path: '/',
				threadId: null,
				postId: null,
			}),
		).toBeNull()
		expect(
			resolveNotificationHref({
				path: '/',
				threadId: 'thread-1',
				postId: null,
			}),
		).toBe('/t/thread-1')
		expect(
			resolveNotificationHref({
				path: null,
				threadId: null,
				postId: null,
			}),
		).toBeNull()
	})

	it('classifies notification target paths for accurate action labels', () => {
		expect(classifyNotificationTarget('/t/1001-hello#post-2')).toBe('post')
		expect(classifyNotificationTarget('/c/general/t/1001-hello')).toBe('post')
		expect(classifyNotificationTarget('/u/alice?tab=notes')).toBe('profile')
		expect(classifyNotificationTarget('/messages/conv-1')).toBe('message')
		expect(classifyNotificationTarget('/collections/col-1')).toBe('collection')
		expect(classifyNotificationTarget('/moderation')).toBe('other')
	})
})

describe('unread badge', () => {
	it('shows nothing for none, the count up to 99 and 99+ beyond', () => {
		expect(formatUnreadBadge(0)).toBeNull()
		expect(formatUnreadBadge(-3)).toBeNull()
		expect(formatUnreadBadge(Number.NaN)).toBeNull()
		expect(formatUnreadBadge(7)).toBe('7')
		expect(formatUnreadBadge(99)).toBe('99')
		expect(formatUnreadBadge(100)).toBe('99+')
	})
})

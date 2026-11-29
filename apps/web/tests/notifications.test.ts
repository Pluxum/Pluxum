import { describe, expect, it } from 'vitest'

import { resolveNotificationHref } from '../app/routes/notifications'

describe('notifications route, slot & API helpers', () => {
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
		expect(
			resolveNotificationHref({
				path: null,
				threadId: null,
				postId: null,
			}),
		).toBeNull()
	})
})

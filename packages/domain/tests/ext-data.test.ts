import { describe, expect, it } from 'vitest'

import { avatarUrlOf, isUnread, readThroughOf, type ThreadDto, type UserDto } from '@pluxum/domain'

function thread(ext: ThreadDto['ext'], lastPostAt = '2026-12-02T00:00:00.000Z') {
	return { ext, lastPostAt }
}

describe('forum-reads data', () => {
	it('reads the moment the viewer has read up to', () => {
		expect(
			readThroughOf(thread({ 'forum-reads': { readThrough: '2026-12-01T00:00:00.000Z' } })),
		).toBe('2026-12-01T00:00:00.000Z')
		expect(readThroughOf(thread({}))).toBeUndefined()
		expect(readThroughOf(thread({ 'forum-reads': { readThrough: 5 } }))).toBeUndefined()
		expect(readThroughOf(thread({ 'forum-reads': null }))).toBeUndefined()
	})

	it('marks activity after it unread, and never without the extension', () => {
		expect(isUnread(thread({ 'forum-reads': { readThrough: '2026-12-01T00:00:00.000Z' } }))).toBe(
			true,
		)
		expect(isUnread(thread({ 'forum-reads': { readThrough: '2026-12-02T00:00:00.000Z' } }))).toBe(
			false,
		)
		expect(isUnread(thread({}))).toBe(false)
	})
})

const user = (ext: UserDto['ext']): UserDto => ({
	id: 'u1',
	handle: 'ann',
	displayName: 'Ann',
	ext,
})

describe('forum-attachments avatars', () => {
	it("accepts only the plugin's own file endpoint", () => {
		const url = '/api/forum/ext/forum-attachments/files/abc'
		expect(avatarUrlOf(user({ 'forum-attachments': { avatarUrl: url } }))).toBe(url)
		expect(
			avatarUrlOf(user({ 'forum-attachments': { avatarUrl: 'https://evil.example/a.png' } })),
		).toBeUndefined()
		expect(avatarUrlOf(user({ 'forum-attachments': {} }))).toBeUndefined()
		expect(avatarUrlOf(user({}))).toBeUndefined()
	})
})

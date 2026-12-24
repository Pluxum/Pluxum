import { describe, expect, it } from 'vitest'

import {
	avatarUrlOf,
	defaultAvatarUrlOf,
	isUnread,
	isUnverified,
	readThroughOf,
	type MetaDto,
	type ThreadDto,
	type UserDto,
} from '@pluxum/domain'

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

it('names the default avatar by the account ID, and none for a stand-in without one', () => {
	const id = '6f9619ff-8b86-4011-b42d-00c04fc964ff'
	expect(defaultAvatarUrlOf({ id })).toBe(`/api/forum/avatars/${id}.png`)
	expect(defaultAvatarUrlOf({ id: '' })).toBeUndefined()
})

const metaOf = (ext: UserDto['ext'] | undefined) =>
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the viewer's user matters here
	({ viewer: { user: ext === undefined ? null : { ext } } }) as unknown as MetaDto

describe('forum-accounts data', () => {
	it('knows a member whose address is not confirmed', () => {
		expect(isUnverified(metaOf({ 'forum-accounts': { unverified: true } }))).toBe(true)
		expect(isUnverified(metaOf({ 'forum-accounts': { unverified: false } }))).toBe(false)
		expect(isUnverified(metaOf({ 'forum-accounts': null }))).toBe(false)
		expect(isUnverified(metaOf({}))).toBe(false)
		expect(isUnverified(metaOf(undefined))).toBe(false)
		expect(isUnverified(null)).toBe(false)
	})
})

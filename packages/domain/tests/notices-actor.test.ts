import { describe, expect, it } from 'vitest'

import { noticeDetail, noticeFields, renameNoticeActor } from '@pluxum/domain'

describe('renameNoticeActor', () => {
	it('words a notice again under another name, touching nothing else that reads like it', () => {
		const before = noticeFields(noticeDetail('notice.reply.topic', { actor: 'Bob', title: 'Bob!' }))
		const after = noticeFields(
			noticeDetail('notice.reply.topic', { actor: 'Ghost', title: 'Bob!' }),
		)
		expect(renameNoticeActor(before, 'Ghost')).toEqual({
			title: after.title,
			titleParams: after.titleParams,
		})
	})

	it('replaces the name in a title without a key, and leaves notices about nobody alone', () => {
		expect(
			renameNoticeActor({ title: 'Bob: hi', titleKey: null, titleParams: { actor: 'Bob' } }, 'X'),
		).toEqual({ title: 'X: hi', titleParams: { actor: 'X' } })
		const notice = { title: 'Welcome', titleKey: null, titleParams: null }
		expect(renameNoticeActor(notice, 'X')).toMatchObject({ title: 'Welcome', titleParams: null })
	})
})

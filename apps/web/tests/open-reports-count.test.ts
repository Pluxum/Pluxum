// @vitest-environment node
// The count of reports waiting for staff, read for the shell (the root loader).
import { beforeEach, describe, expect, it } from 'vitest'

import { forumApi, setInProcessApiFetch } from '../app/lib/forum-api.server'

const calls: string[] = []

beforeEach(() => {
	calls.length = 0
	setInProcessApiFetch((request) => {
		calls.push(new URL(request.url).pathname + new URL(request.url).search)
		return Promise.resolve(
			Response.json({ items: [], page: 1, pageSize: 1, total: 4, openCount: 3 }),
		)
	})
})

describe('open reports count', () => {
	it('is the queue’s open count, read with a page of one', async () => {
		const request = new Request('http://localhost/', { headers: { cookie: 'forum_session=abc' } })
		const result = await forumApi.openReportsCount(request)
		expect(result).toEqual({ ok: true, value: { count: 3 } })
		expect(calls).toEqual(['/api/forum/ext/forum-moderation/queue?status=open&pageSize=1'])
	})

	it('is zero for a visitor without a session, without asking', async () => {
		const result = await forumApi.openReportsCount(new Request('http://localhost/'))
		expect(result).toEqual({ ok: true, value: { count: 0 } })
		expect(calls).toEqual([])
	})
})

import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { describe, expect, it } from 'vitest'
import { ForumModesPlugin, LIVE_EXT_ID, MODES_MIGRATIONS_DIR, POLLS_EXT_ID } from '../src'

const FakeAuth = createFakeAuthPlugin()

describe('ForumModesPlugin (live)', () => {
	it('streams live replies via bus long-poll and generates an automatic recap on end', async () => {
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumModesPlugin, { migrations: MODES_MIGRATIONS_DIR })
		await harness.runtime.startAll()
		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
		const adminP = await core.principalOf(adminUser.id)
		const aliceP = await core.principalOf(alice.id)
		const bobP = await core.principalOf(bob.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
		const thread = (
			await core.createThread(aliceP, {
				categoryId: talk.id,
				title: 'Launch Keynote',
				body: 'Welcome!',
			})
		).unwrap()

		const started = await client(harness, alice.id).post('/ext/forum-live/start', {
			threadId: thread.id,
		})
		expect(started.status).toBe(200)
		expect(started.body.status).toBe('live')

		const detail = await client(harness).get(`/threads/${thread.id}`)
		expect(detail.body.thread.ext[LIVE_EXT_ID].status).toBe('live')

		// Long-poll waits and wakes as soon as Bob posts a live reply.
		const waitingStream = client(harness).get(
			`/ext/forum-live/stream?threadId=${thread.id}&afterFloor=1&wait=1`,
		)
		await new Promise((r) => setTimeout(r, 40))
		await core.createPost(bobP, { threadId: thread.id, body: 'Awesome update!' })
		const streamed = await waitingStream
		expect(streamed.status).toBe(200)
		expect(streamed.body.posts).toHaveLength(1)
		expect(streamed.body.posts[0].authorDisplayName).toBe('Bob')

		// End live -> generates recap post.
		const ended = await client(harness, alice.id).post('/ext/forum-live/end', {
			threadId: thread.id,
		})
		expect(ended.status).toBe(200)
		expect(ended.body.status).toBe('ended')
		expect(typeof ended.body.recapPostId).toBe('string')

		const afterEnd = await client(harness).get(`/threads/${thread.id}`)
		expect(afterEnd.body.thread.ext[LIVE_EXT_ID].status).toBe('ended')
		const lastPost = afterEnd.body.posts.items.at(-1)
		expect(lastPost.id).toBe(ended.body.recapPostId)
		expect(lastPost.bodyHtml).toContain('现场回顾纪要')
	})

	it('lets an anonymous author run their topic and recaps only what the session said', async () => {
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumModesPlugin, { migrations: MODES_MIGRATIONS_DIR })
		await harness.runtime.startAll()
		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		const admin = (await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })).unwrap()
		;(await core.grantRole(admin.id, 'admin')).unwrap()
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
		const talk = (
			await core.createCategory(await core.principalOf(admin.id), { name: 'Talk', slug: 'talk' })
		).unwrap()
		const thread = (
			await core.createThread(await core.principalOf(alice.id), {
				categoryId: talk.id,
				title: 'Quiet',
				body: 'Opening',
				anonymous: true,
			})
		).unwrap()
		const bobP = await core.principalOf(bob.id)
		;(await core.createPost(bobP, { threadId: thread.id, body: 'before the session' })).unwrap()

		// Only the author is told they may, although the topic shows someone else.
		const extFor = async (userId: string) =>
			(await client(harness, userId).get(`/threads/${thread.id}`)).body.thread.ext
		expect(await extFor(alice.id)).toMatchObject({
			[LIVE_EXT_ID]: { canStart: true },
			[POLLS_EXT_ID]: { canCreate: true },
		})
		expect((await extFor(bob.id))[LIVE_EXT_ID]).toBeUndefined()
		const poll = await client(harness, alice.id).post(`/ext/${POLLS_EXT_ID}/create`, {
			threadId: thread.id,
			options: ['yes', 'no'],
		})
		expect(poll.status).toBe(200)

		const asAlice = client(harness, alice.id)
		expect((await asAlice.post('/ext/forum-live/start', { threadId: thread.id })).status).toBe(200)
		for (let i = 1; i <= 105; i += 1) {
			// oxlint-disable-next-line no-await-in-loop -- floors are numbered in order.
			;(await core.createPost(bobP, { threadId: thread.id, body: `said ||secret|| ${i}` })).unwrap()
		}
		const ends = await Promise.all([
			asAlice.post('/ext/forum-live/end', { threadId: thread.id }),
			asAlice.post('/ext/forum-live/end', { threadId: thread.id }),
		])
		expect(ends.map((end) => end.status)).toEqual([200, 200])
		const recap = (await core.listPostsSince(bobP, thread.id, 107)).unwrap()
		expect(recap).toHaveLength(1)
		expect(recap[0]?.body).toContain('共产生 **105** 条发言，**1** 位成员参与')
		expect(recap[0]?.body).toContain('(#107)')
		expect(recap[0]?.body).not.toContain('secret')
	})
})

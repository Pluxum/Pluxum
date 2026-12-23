import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { describe, expect, it } from 'vitest'
import { ANONYMOUS_EXT_ID, ForumModesPlugin, MODES_MIGRATIONS_DIR } from '../src'

const FakeAuth = createFakeAuthPlugin()

describe('ForumModesPlugin (anonymous)', () => {
	it('masks authors consistently per thread while preserving ownership and moderator reveal', async () => {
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
		const mod = (await core.ensureUser({ subject: 'test:mod', displayName: 'Mod' })).unwrap()
		;(await core.grantRole(mod.id, 'moderator')).unwrap()
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()

		const adminP = await core.principalOf(adminUser.id)
		const aliceP = await core.principalOf(alice.id)
		const bobP = await core.principalOf(bob.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
		const thread = (
			await core.createThread(aliceP, {
				categoryId: talk.id,
				title: 'Confession',
				body: 'My secret story',
				anonymous: true,
			})
		).unwrap()
		await core.createPost(bobP, { threadId: thread.id, body: 'Stay strong!' })
		await core.createPost(aliceP, { threadId: thread.id, body: 'Thank you' })

		// Guest/Bob views thread: authors masked, Alice matches across floor #1 and #3.
		const detail = await client(harness, bob.id).get(`/threads/${thread.id}`)
		expect(detail.body.thread.ext[ANONYMOUS_EXT_ID]).toEqual({ anonymous: true })
		const p1 = detail.body.posts.items[0]
		const p2 = detail.body.posts.items[1]
		const p3 = detail.body.posts.items[2]
		expect(p1.author.id).not.toBe(alice.id)
		expect(p1.author.handle).toBe('anon-1')
		expect(p1.author.displayName).toBe('匿名楼主')
		expect(p3.author.id).toBe(p1.author.id)
		expect(p2.author.handle).toBe('anon-2')
		expect(p2.author.id).not.toBe(bob.id)
		expect(p2.author.ext[ANONYMOUS_EXT_ID]).toEqual({ anonymous: true, aliasNumber: 2 })
		// Ownership permissions remain intact for Bob on his own reply (#2), not on Alice's (#1).
		expect(p2.can.edit).toBe(true)
		expect(p1.can.edit).toBe(false)

		// Recent thread list also masks the thread author.
		const recent = await client(harness).get('/threads')
		expect(recent.body.items[0].author.id).toBe(p1.author.id)

		// Non-moderator cannot reveal real identities; moderator can and leaves an audit log record.
		const recorded: Array<{
			actorId: string
			action: string
			targetType: string
			targetId: string
		}> = []
		const unregisterLogger = core.registerModerationLogger('test.audit', async (entry) => {
			recorded.push({
				actorId: entry.actorId,
				action: entry.action,
				targetType: entry.targetType,
				targetId: entry.targetId,
			})
		})
		const denied = await client(harness, bob.id).get(
			`/ext/forum-anonymous/reveal?threadId=${thread.id}`,
		)
		expect(denied.status).toBe(403)
		expect(recorded).toHaveLength(0)
		const revealed = await client(harness, mod.id).get(
			`/ext/forum-anonymous/reveal?threadId=${thread.id}`,
		)
		expect(revealed.status).toBe(200)
		expect(revealed.body.aliases).toHaveLength(2)
		expect(revealed.body.aliases[0].userId).toBe(alice.id)
		expect(revealed.body.aliases[1].userId).toBe(bob.id)
		expect(recorded).toEqual([
			{
				actorId: mod.id,
				action: 'anonymous.revealed',
				targetType: 'thread',
				targetId: thread.id,
			},
		])
		unregisterLogger()

		// A removed account's number is not handed out again, and Ghost speaks for nobody.
		;(await core.removeUser(bob.id)).unwrap()
		const carol = (await core.ensureUser({ subject: 'test:carol', displayName: 'Carol' })).unwrap()
		await core.createPost(await core.principalOf(carol.id), { threadId: thread.id, body: 'Hi' })
		const later = await client(harness, alice.id).get(`/threads/${thread.id}`)
		const names = later.body.posts.items.map(
			(p: { author: { displayName: string } }) => p.author.displayName,
		)
		expect(names.slice(0, 3)).toEqual(['匿名楼主', '已注销成员', '匿名楼主'])
		// Ghost and Carol are numbered in one pass, so Carol is #3 or #4, never Bob's #2.
		expect(names[3]).toMatch(/^匿名 #[34]$/)

		const fresh = (
			await core.createThread(aliceP, {
				categoryId: talk.id,
				title: 'Private author',
				body: 'Anonymous at creation',
				anonymous: true,
			})
		).unwrap()
		expect(fresh.author.id).not.toBe(alice.id)
		const profile = (await core.getUserProfile(bobP, alice.id)).unwrap()
		expect(profile.threads.items).toHaveLength(0)
		expect(profile.threadCount).toBe(0)
		expect(await core.listRecentPublicPostsByUser(alice.id)).toEqual([])
	})
})

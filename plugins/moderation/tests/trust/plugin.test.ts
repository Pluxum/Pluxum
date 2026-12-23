import {
	ForumApiPlugin,
	CORE_MIGRATIONS_DIR,
	ForumCorePlugin,
	ForumMarkdownPlugin,
} from '@pluxum/core'
import { ForumPostsPlugin, POSTS_MIGRATIONS_DIR } from '@pluxum/posts'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForumTrustPlugin, TRUST_EXT_ID, TRUST_MIGRATIONS_DIR } from '../../src/index.ts'

const ORIGIN = 'https://forum.example'
const FakeAuth = createFakeAuthPlugin({ publicOrigin: ORIGIN })

afterEach(() => {
	vi.useRealTimers()
})

/** A forum with the trust plugin, one category and a thread an admin opened. */
async function setUp(initialConfig: Readonly<Record<string, unknown>> = {}) {
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(ForumMarkdownPlugin)
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
	harness.register(ForumTrustPlugin, { migrations: TRUST_MIGRATIONS_DIR, initialConfig })
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
	const admin = (await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })).unwrap()
	;(await core.grantRole(admin.id, 'admin')).unwrap()
	const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
	const adminP = await core.principalOf(admin.id)
	const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
	const thread = (
		await core.createThread(adminP, { categoryId: talk.id, title: 'Rules', body: 'hi' })
	).unwrap()
	return {
		harness,
		core,
		admin,
		bob,
		thread,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

describe('ForumTrustPlugin', () => {
	it('blocks TL0 external links & hourly flood, and unlocks via heartbeat or admin pin', async () => {
		const delivered: unknown[] = []
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(ForumMarkdownPlugin)
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
		harness.register(ForumTrustPlugin, { migrations: TRUST_MIGRATIONS_DIR })
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		core.registerNotificationChannel({
			id: 'test.capture',
			deliver: (n) => {
				delivered.push(n)
			},
		})
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const adminP = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()

		// Admin (exempt) can post external links immediately.
		const seed = (
			await core.createThread(adminP, {
				categoryId: talk.id,
				title: 'Rules',
				body: 'See https://example.com',
			})
		).unwrap()
		const t2 = (
			await core.createThread(adminP, { categoryId: talk.id, title: 'Guide 2', body: 'hi' })
		).unwrap()
		const t3 = (
			await core.createThread(adminP, { categoryId: talk.id, title: 'Guide 3', body: 'hi' })
		).unwrap()

		// TL0 Bob cannot post external links, but can post plain text up to hourly limit (5).
		const bobP = await core.principalOf(bob.id)
		const linkBlocked = await core.createPost(bobP, {
			threadId: seed.id,
			body: 'Visit https://spam.example',
		})
		expect(linkBlocked.isErr()).toBe(true)

		await Promise.all([
			core.createPost(bobP, { threadId: seed.id, body: 'msg 1' }),
			core.createPost(bobP, { threadId: seed.id, body: 'msg 2' }),
			core.createPost(bobP, { threadId: seed.id, body: 'msg 3' }),
			core.createPost(bobP, { threadId: seed.id, body: 'msg 4' }),
			core.createPost(bobP, { threadId: seed.id, body: 'msg 5' }),
		])
		const sixth = await core.createPost(bobP, { threadId: seed.id, body: 'msg 6' })
		expect(sixth.isErr()).toBe(true)

		// Bob promotes to TL1 via reading 3 threads and accumulating >= 120s.
		vi.useFakeTimers({ toFake: ['Date'] })
		const beat = (threadId: string) => {
			vi.setSystemTime(Date.now() + 45_000)
			return client(harness, bob.id).post('/ext/forum-trust/heartbeat', { threadId, seconds: 45 })
		}
		await beat(seed.id)
		await beat(t2.id)
		await beat(t3.id)
		const promoted = await beat(t3.id)
		expect(promoted.status).toBe(200)
		expect(promoted.body.level).toBe(1)
		expect(promoted.body.canPostLinks).toBe(true)
		expect(delivered.length).toBeGreaterThanOrEqual(1)

		// Now Bob can post external links & user ext carries TL1.
		const linkAllowed = await core.createPost(bobP, {
			threadId: seed.id,
			body: 'Helpful ref: https://docs.example',
		})
		expect(linkAllowed.isOk()).toBe(true)
		expect(linkAllowed.unwrap().author.ext?.[TRUST_EXT_ID]).toEqual({
			level: 1,
			label: 'TL1 基本成员',
			pinned: false,
		})

		// Non-admin cannot set levels; admin can override Alice to TL3.
		const forbiddenOverride = await client(harness, bob.id).post('/ext/forum-trust/set-level', {
			userId: alice.id,
			level: 3,
		})
		expect(forbiddenOverride.status).toBe(403)
		const adminOverride = await client(harness, adminUser.id).post('/ext/forum-trust/set-level', {
			userId: alice.id,
			level: 3,
		})
		expect(adminOverride.status).toBe(200)
		expect(adminOverride.body.level).toBe(3)
	})

	it('tells others only the level, and records visits only from the member’s own reading', async () => {
		await using env = await setUp()
		const { harness, admin, bob } = env
		const status = async (viewer?: string) =>
			(await client(harness, viewer).get(`/ext/forum-trust/status?userId=${bob.id}`)).body

		const stranger = await status()
		expect(stranger).toEqual({ userId: bob.id, level: 0, label: 'TL0 新手' })
		expect(await status(admin.id)).toMatchObject({ visitDays: 0, posts: 0 })
		// Looking, by anyone, is not a visit of Bob's
		expect(await status(bob.id)).toMatchObject({ visitDays: 0, readSeconds: 0 })
	})

	it('credits no more reading than the time between heartbeats, and each thread once', async () => {
		await using env = await setUp()
		const { harness, bob, thread } = env
		vi.useFakeTimers({ toFake: ['Date'] })
		const beat = async () =>
			(
				await client(harness, bob.id).post('/ext/forum-trust/heartbeat', {
					threadId: thread.id,
					seconds: 300,
				})
			).body

		expect(await beat()).toMatchObject({ readSeconds: 30, threadsEntered: 1, visitDays: 1 })
		expect(await beat()).toMatchObject({ readSeconds: 30, threadsEntered: 1 })
		vi.setSystemTime(Date.now() + 20_000)
		expect(await beat()).toMatchObject({ readSeconds: 50, threadsEntered: 1, visitDays: 1 })
	})

	it('judges TL0 links as rendered, letting links within the forum through', async () => {
		// Refused writes count against the hourly allowance too.
		await using env = await setUp({ tl0HourlyPostLimit: 20 })
		const { core, bob, thread } = env
		const bobP = await core.principalOf(bob.id)
		const reply = (body: string) => core.createPost(bobP, { threadId: thread.id, body })

		const outside = [
			'www.evil.com',
			'[x](https:&#47;&#47;evil.com)',
			'[x](https:\\/\\/evil.com)',
			`[x](${ORIGIN}.evil.com/)`,
		]
		const refused = await Promise.all(outside.map(reply))
		expect(refused.map((result) => result.isErr() && result.error.key)).toEqual(
			outside.map(() => 'trust.links_locked'),
		)
		const within = [`see ${ORIGIN}/t/1`, '[home](/)', '`https://example.com`']
		const accepted = await Promise.all(within.map(reply))
		expect(accepted.map((result) => result.isOk())).toEqual(within.map(() => true))
	})
})

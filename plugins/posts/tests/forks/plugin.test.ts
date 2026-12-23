import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { describe, expect, it } from 'vitest'
import { FORKS_EXT_ID, FORKS_MIGRATIONS_DIR, ForumForksPlugin } from '../../src/forks/index.ts'

const FakeAuth = createFakeAuthPlugin()

describe('ForumForksPlugin', () => {
	it('forks a post into a new thread with bidirectional visibility-filtered links and edges', async () => {
		const delivered: unknown[] = []
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumForksPlugin, { migrations: FORKS_MIGRATIONS_DIR })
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
		const admin = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
		const secret = (await core.createCategory(admin, { name: 'Secret', slug: 'secret' })).unwrap()
		;(
			await core.setRoleGrant(admin, 'guest', {
				node: 'category.view',
				categoryId: secret.id,
				value: false,
			})
		).unwrap()
		;(
			await core.setRoleGrant(admin, 'member', {
				node: 'category.view',
				categoryId: secret.id,
				value: false,
			})
		).unwrap()
		;(
			await core.setRoleGrant(admin, 'admin', {
				node: 'category.view',
				categoryId: secret.id,
				value: true,
			})
		).unwrap()

		const original = (
			await core.createThread(admin, {
				categoryId: talk.id,
				title: 'Main Topic',
				body: 'Opening post',
			})
		).unwrap()
		const reply = (
			await core.createPost(admin, {
				threadId: original.id,
				body: 'Interesting side tangent about tooling.',
			})
		).unwrap()

		// Bob forks reply into public board `talk`.
		const forked = await client(harness, bob.id).post('/ext/forum-forks/create', {
			postId: reply.id,
			categoryId: talk.id,
			title: 'Tooling Deep Dive',
			body: 'Continuing here.',
			includeQuote: true,
		})
		expect(forked.status).toBe(200)
		expect(delivered).toHaveLength(1)

		// Admin forks opening post into private board `secret`.
		const opening = (await client(harness).get(`/threads/${original.id}`)).body.posts.items[0]
		const secretFork = await client(harness, adminUser.id).post('/ext/forum-forks/create', {
			postId: opening.id,
			categoryId: secret.id,
			title: 'Internal Review',
		})
		expect(secretFork.status).toBe(200)

		// Guest sees only public fork on original thread, while admin sees both.
		const guestOriginal = (await client(harness).get(`/threads/${original.id}`)).body
		expect(guestOriginal.thread.ext[FORKS_EXT_ID]).toEqual({ forkedToCount: 1 })
		expect(guestOriginal.posts.items[1].ext[FORKS_EXT_ID].forkedTo).toHaveLength(1)
		expect(guestOriginal.posts.items[0].ext[FORKS_EXT_ID]).toBeUndefined()

		const guestForked = (await client(harness).get(`/threads/${forked.body.threadId}`)).body
		expect(guestForked.thread.ext[FORKS_EXT_ID].forkedFrom.title).toBe('Main Topic')
		expect(guestForked.thread.ext[FORKS_EXT_ID].forkedFrom.postNumber).toBe(2)

		const linksSeenByAdmin = async () =>
			(await client(harness, adminUser.id).get(`/threads/${original.id}`)).body.thread.ext[
				FORKS_EXT_ID
			]
		expect(await linksSeenByAdmin()).toEqual({ forkedToCount: 2 })

		// Deleting target thread deletes fork link.
		;(await core.deleteThread(admin, forked.body.threadId)).unwrap()
		expect(await linksSeenByAdmin()).toEqual({ forkedToCount: 1 })
	})
})

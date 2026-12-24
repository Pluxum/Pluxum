import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { ForumPostsPlugin, POSTS_MIGRATIONS_DIR } from '@pluxum/posts'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { describe, expect, it, vi } from 'vitest'
import { DIGEST_MIGRATIONS_DIR, ForumDigestPlugin } from '../../src/index.ts'

const FakeAuth = createFakeAuthPlugin({ publicOrigin: 'https://forum.example' })

describe('ForumDigestPlugin', () => {
	it('tracks away watermark, shows visible recap, dismisses it, and sends weekly digest', async () => {
		const sentMails: Array<Readonly<{ to: string; subject: string; text: string }>> = []
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
		harness.register(ForumDigestPlugin, { migrations: DIGEST_MIGRATIONS_DIR })
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		const auth = harness.runtime.getService('auth')
		if (!auth) throw new Error('the auth service is not active')
		const digest = harness.runtime.getService('digest')
		if (!digest) throw new Error('the digest service is not active')

		auth.registerMailer({
			canSend: () => true,
			sendTransactional: (msg) => {
				sentMails.push(msg)
				return true
			},
		})

		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		await core.setContactEmail(adminUser.id, 'admin@example.com')
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
		await core.setContactEmail(bob.id, 'bob@example.com')

		const adminP = await core.principalOf(adminUser.id)
		const bobP = await core.principalOf(bob.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
		const secret = (await core.createCategory(adminP, { name: 'Secret', slug: 'secret' })).unwrap()
		;(
			await core.setRoleGrant(adminP, 'guest', {
				node: 'category.view',
				categoryId: secret.id,
				value: false,
			})
		).unwrap()
		;(
			await core.setRoleGrant(adminP, 'member', {
				node: 'category.view',
				categoryId: secret.id,
				value: false,
			})
		).unwrap()
		;(
			await core.setRoleGrant(adminP, 'admin', {
				node: 'category.view',
				categoryId: secret.id,
				value: true,
			})
		).unwrap()

		// Initial touch sets watermark before the new posts using the server clock (ignores client nowIso).
		const now = Date.now()
		const t0 = now - 48 * 3_600_000
		const bobsThread = (
			await core.createThread(bobP, { categoryId: talk.id, title: 'Bobs Topic', body: 'hello' })
		).unwrap()
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0)
		try {
			await client(harness, bob.id).post('/ext/forum-digest/touch', {
				nowIso: new Date(now).toISOString(),
			})
		} finally {
			nowSpy.mockRestore()
		}

		// While Bob is away: reply to Bob's thread, a public thread, and a secret thread.
		await core.createPost(adminP, {
			threadId: bobsThread.id,
			body: 'Admin replied while you slept',
		})
		await core.createThread(adminP, { categoryId: talk.id, title: 'Hot News', body: 'big news' })
		await core.createThread(adminP, {
			categoryId: secret.id,
			title: 'Classified',
			body: 'do not leak',
		})

		// Bob returns 48h later -> triggers away recap; secret thread is excluded.
		const touchedBack = await client(harness, bob.id).post('/ext/forum-digest/touch', {})
		expect(touchedBack.body.awaySince).toBeTruthy()

		const recap = await client(harness, bob.id).get('/ext/forum-digest/recap')
		expect(recap.status).toBe(200)
		expect(recap.body.show).toBe(true)
		expect(recap.body.repliedThreads).toHaveLength(1)
		const hotList: unknown[] = Array.isArray(recap.body.hotThreads) ? recap.body.hotThreads : []
		const hotTitles = hotList.map((t: unknown) =>
			typeof t === 'object' && t !== null && 'title' in t ? String(t.title) : '',
		)
		expect(hotTitles).toContain('Hot News')
		expect(hotTitles).not.toContain('Classified')

		// Dismiss hides it.
		await client(harness, bob.id).post('/ext/forum-digest/dismiss', {})
		const afterDismiss = await client(harness, bob.id).get('/ext/forum-digest/recap')
		expect(afterDismiss.body.show).toBe(false)

		// Weekly digest emails Bob & Admin once, and respects opt-out.
		const firstSend = await digest.runWeeklyDigest()
		expect(firstSend.sent).toBe(2)
		expect(sentMails).toHaveLength(2)
		const secondSend = await digest.runWeeklyDigest(Date.now() + 60_000)
		expect(secondSend.sent).toBe(0)

		await client(harness, bob.id).post('/ext/forum-digest/set-preferences', {
			weeklyEnabled: false,
		})
		const nextWeekSend = await digest.runWeeklyDigest(Date.now() + 8 * 86_400_000)
		expect(nextWeekSend.sent).toBe(1)
	})
})

import { ForumApiPlugin } from '@pluxum/api'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { ForumPostsPlugin, POSTS_MIGRATIONS_DIR } from '@pluxum/posts'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import { BOUNTY_EXT_ID, BOUNTY_MIGRATIONS_DIR, ForumBountyPlugin } from '../src'

class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const fake = {
			authenticate: (request: Request): Promise<Authentication> => {
				const user = request.headers.get('x-test-user')
				return Promise.resolve(
					user === null ? { status: 'guest' } : { status: 'authenticated', userId: user },
				)
			},
			allowsOrigin: (request: Request) => !request.headers.has('origin'),
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what these routes call
		return fake as unknown as ForumAuth
	}
}

function client(harness: TestRuntimeHarness, userId?: string) {
	const identity: Record<string, string> = userId === undefined ? {} : { 'x-test-user': userId }
	const send = async (path: string, init: RequestInit = {}) => {
		const response = await harness.request(`/api/forum${path}`, init)
		const text = await response.text()
		return { status: response.status, body: text ? JSON.parse(text) : undefined }
	}
	return {
		get: (path: string) => send(path, { headers: identity }),
		post: (path: string, payload: unknown) =>
			send(path, {
				method: 'POST',
				headers: { ...identity, 'content-type': 'application/json' },
				body: JSON.stringify(payload),
			}),
	}
}

describe('ForumBountyPlugin', () => {
	it('escrows points, pays out automatically when solved, and refunds on expiry', async () => {
		const delivered: unknown[] = []
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
		harness.register(ForumBountyPlugin, { migrations: BOUNTY_MIGRATIONS_DIR })
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		const bounty = harness.runtime.getService('bounty')
		if (!bounty) throw new Error('the bounty service is not active')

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
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
		const adminP = await core.principalOf(adminUser.id)
		const aliceP = await core.principalOf(alice.id)
		const bobP = await core.principalOf(bob.id)
		const talk = (await core.createCategory(adminP, { name: 'QA', slug: 'qa' })).unwrap()

		const q1 = (
			await core.createThread(aliceP, { categoryId: talk.id, title: 'Help 1', body: 'How to fix?' })
		).unwrap()
		const bobAnswer = (
			await core.createPost(bobP, { threadId: q1.id, body: 'Try restarting the worker.' })
		).unwrap()

		// Bob gets reaction points on his answer.
		const reacted = await client(harness, alice.id).post('/ext/forum-reactions/react', {
			postId: bobAnswer.id,
			on: true,
			kind: 'like',
		})
		expect(reacted.status).toBe(200)
		const bobBefore = await client(harness, bob.id).get('/ext/forum-bounty/wallet')
		// 100 initial + 2 post + 1 reaction = 103
		expect(bobBefore.body.balance).toBe(103)

		// Alice creates a 40-point bounty on q1.
		const created = await client(harness, alice.id).post('/ext/forum-bounty/create', {
			threadId: q1.id,
			amount: 40,
			days: 3,
		})
		expect(created.status).toBe(200)
		expect(created.body.status).toBe('open')

		const aliceAfterEscrow = await client(harness, alice.id).get('/ext/forum-bounty/wallet')
		// 100 initial + 2 thread - 40 escrow = 62
		expect(aliceAfterEscrow.body.balance).toBe(62)

		// Accepting Bob's reply via ForumSolved automatically awards the 40-point bounty!
		const solved = await client(harness, alice.id).post('/ext/forum-solved/accept', {
			postId: bobAnswer.id,
			on: true,
		})
		expect(solved.status).toBe(200)

		const bobAfterWin = await client(harness, bob.id).get('/ext/forum-bounty/wallet')
		expect(bobAfterWin.body.balance).toBe(143)
		const q1Detail = await client(harness).get(`/threads/${q1.id}`)
		expect(q1Detail.body.thread.ext[BOUNTY_EXT_ID].status).toBe('awarded')
		expect(q1Detail.body.thread.ext[BOUNTY_EXT_ID].winnerPostId).toBeTypeOf('string')
		expect(q1Detail.body.thread.ext[BOUNTY_EXT_ID]).not.toHaveProperty('winnerUserId')
		expect(q1Detail.body.thread.ext[BOUNTY_EXT_ID]).not.toHaveProperty('sponsorId')
		// Delivered accepted + bounty.awarded notices.
		expect(delivered.length).toBeGreaterThanOrEqual(2)

		// Second bounty expires and refunds Sponsor.
		const q2 = (
			await core.createThread(aliceP, { categoryId: talk.id, title: 'Help 2', body: 'Unanswered' })
		).unwrap()
		await client(harness, alice.id).post('/ext/forum-bounty/create', {
			threadId: q2.id,
			amount: 30,
			days: 1,
		})
		const aliceBeforeRefund = await client(harness, alice.id).get('/ext/forum-bounty/wallet')
		const refunded = await bounty.tick(Date.now() + 2 * 86_400_000)
		expect(refunded).toBe(1)
		const aliceAfterRefund = await client(harness, alice.id).get('/ext/forum-bounty/wallet')
		expect(aliceAfterRefund.body.balance).toBe(aliceBeforeRefund.body.balance + 30)

		const targets = await Promise.all(
			['First', 'Second'].map((title) =>
				core.createThread(aliceP, { categoryId: talk.id, title, body: 'Concurrent escrow' }),
			),
		)
		const balance = (await client(harness, alice.id).get('/ext/forum-bounty/wallet')).body.balance
		const attempts = await Promise.all(
			targets.map((thread) =>
				client(harness, alice.id).post('/ext/forum-bounty/create', {
					threadId: thread.unwrap().id,
					amount: balance,
				}),
			),
		)
		expect(attempts.filter((result) => result.status === 200)).toHaveLength(1)
		expect((await client(harness, alice.id).get('/ext/forum-bounty/wallet')).body.balance).toBe(0)
	})
})

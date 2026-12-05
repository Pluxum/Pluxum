import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { ForumReactionsPlugin } from '@pluxum/reactions'
import { ForumSolvedPlugin } from '@pluxum/solved'
import { Plugin } from '@pluxel/core'
import { nodePostgres } from '@pluxel/services/pg/node-postgres'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { BOUNTY_EXT_ID, ForumBountyPlugin } from '../src'

@Plugin(ForumAuth)
class FakeAuth extends ForumAuth {
	override loginAvailable(): boolean {
		return true
	}
	override authenticate(request: Request): Promise<Authentication> {
		const user = request.headers.get('x-test-user')
		return Promise.resolve(
			user === null ? { status: 'guest' } : { status: 'authenticated', userId: user },
		)
	}
	override allowsOrigin(): boolean {
		return true
	}
	override beginLogin(): never {
		throw new Error('not used')
	}
	override completeLogin(): never {
		throw new Error('not used')
	}
	override logout(): never {
		throw new Error('not used')
	}
	override logoutEverywhere(): never {
		throw new Error('not used')
	}
	override revokeUserSessions(): Promise<number> {
		return Promise.resolve(0)
	}
	override backchannelLogout(): never {
		throw new Error('not used')
	}
	override publicOrigin(): string | null {
		return 'https://forum.example'
	}
	override openSession(): never {
		throw new Error('not used')
	}
	override testLoginAvailable(): boolean {
		return false
	}
	override testLogin(): never {
		throw new Error('not used')
	}
}

const createHost = () =>
	createTestHost({
		services: [
			elysia(),
			process.env.FORUM_TEST_BOUNTY_POSTGRES_URL
				? postgres(nodePostgres({ connectionString: process.env.FORUM_TEST_BOUNTY_POSTGRES_URL }))
				: postgres(pglite({ dataDir: 'memory://' })),
		],
	})

type Host = Awaited<ReturnType<typeof createHost>>

function client(host: Host, userId?: string) {
	const identity: Record<string, string> = userId === undefined ? {} : { 'x-test-user': userId }
	const send = async (request: Request) => {
		const response = await host.http.fetch(request)
		const text = await response.text()
		return { status: response.status, body: text ? JSON.parse(text) : undefined }
	}
	const url = (path: string) => new URL(`/api/forum${path}`, host.http.origin)
	return {
		get: (path: string) => send(new Request(url(path), { headers: identity })),
		post: (path: string, payload: unknown) =>
			send(
				new Request(url(path), {
					method: 'POST',
					headers: { ...identity, 'content-type': 'application/json' },
					body: JSON.stringify(payload),
				}),
			),
	}
}

describe('ForumBountyPlugin', () => {
	it('escrows points, pays out automatically when solved, and refunds on expiry', async () => {
		const delivered: unknown[] = []
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumReactionsPlugin.nodeAddress())
			change.start(ForumSolvedPlugin.nodeAddress())
			change.start(ForumBountyPlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const bounty = host.require(ForumBountyPlugin.nodeAddress())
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
		const reacted = await client(host, alice.id).post('/ext/forum-reactions/react', {
			postId: bobAnswer.id,
			on: true,
			kind: 'like',
		})
		expect(reacted.status).toBe(200)
		const bobBefore = await client(host, bob.id).get('/ext/forum-bounty/wallet')
		// 100 initial + 2 post + 1 reaction = 103
		expect(bobBefore.body.balance).toBe(103)

		// Alice creates a 40-point bounty on q1.
		const created = await client(host, alice.id).post('/ext/forum-bounty/create', {
			threadId: q1.id,
			amount: 40,
			days: 3,
		})
		expect(created.status).toBe(200)
		expect(created.body.status).toBe('open')

		const aliceAfterEscrow = await client(host, alice.id).get('/ext/forum-bounty/wallet')
		// 100 initial + 2 thread - 40 escrow = 62
		expect(aliceAfterEscrow.body.balance).toBe(62)

		// Accepting Bob's reply via ForumSolved automatically awards the 40-point bounty!
		const solved = await client(host, alice.id).post('/ext/forum-solved/accept', {
			postId: bobAnswer.id,
			on: true,
		})
		expect(solved.status).toBe(200)

		const bobAfterWin = await client(host, bob.id).get('/ext/forum-bounty/wallet')
		expect(bobAfterWin.body.balance).toBe(143)
		const q1Detail = await client(host).get(`/threads/${q1.id}`)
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
		await client(host, alice.id).post('/ext/forum-bounty/create', {
			threadId: q2.id,
			amount: 30,
			days: 1,
		})
		const aliceBeforeRefund = await client(host, alice.id).get('/ext/forum-bounty/wallet')
		const refunded = await bounty.tick(Date.now() + 2 * 86_400_000)
		expect(refunded).toBe(1)
		const aliceAfterRefund = await client(host, alice.id).get('/ext/forum-bounty/wallet')
		expect(aliceAfterRefund.body.balance).toBe(aliceBeforeRefund.body.balance + 30)

		const targets = await Promise.all(
			['First', 'Second'].map((title) =>
				core.createThread(aliceP, { categoryId: talk.id, title, body: 'Concurrent escrow' }),
			),
		)
		const balance = (await bounty.getWallet(aliceP)).unwrap().balance
		const attempts = await Promise.all(
			targets.map((thread) =>
				bounty.createBounty(aliceP, { threadId: thread.unwrap().id, amount: balance }),
			),
		)
		expect(attempts.filter((result) => result.isOk())).toHaveLength(1)
		expect((await bounty.getWallet(aliceP)).unwrap().balance).toBe(0)
	})
})

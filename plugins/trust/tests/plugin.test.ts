import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { ForumReactionsPlugin } from '@pluxum/reactions'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumTrustPlugin, TRUST_EXT_ID } from '../src'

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
		services: [elysia(), postgres(pglite({ dataDir: 'memory://' }))],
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

describe('ForumTrustPlugin', () => {
	it('blocks TL0 external links & hourly flood, and unlocks via heartbeat or admin pin', async () => {
		const delivered: unknown[] = []
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumReactionsPlugin.nodeAddress())
			change.start(ForumTrustPlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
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
		await client(host, bob.id).post('/ext/forum-trust/heartbeat', {
			threadId: seed.id,
			seconds: 60,
		})
		await client(host, bob.id).post('/ext/forum-trust/heartbeat', {
			threadId: t2.id,
			seconds: 60,
		})
		const promoted = await client(host, bob.id).post('/ext/forum-trust/heartbeat', {
			threadId: t3.id,
			seconds: 10,
		})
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
		const forbiddenOverride = await client(host, bob.id).post('/ext/forum-trust/set-level', {
			userId: alice.id,
			level: 3,
		})
		expect(forbiddenOverride.status).toBe(403)
		const adminOverride = await client(host, adminUser.id).post('/ext/forum-trust/set-level', {
			userId: alice.id,
			level: 3,
		})
		expect(adminOverride.status).toBe(200)
		expect(adminOverride.body.level).toBe(3)
	})
})

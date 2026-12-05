import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ANONYMOUS_EXT_ID, ForumAnonymousPlugin } from '../src'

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

describe('ForumAnonymousPlugin', () => {
	it('masks authors consistently per thread while preserving ownership and moderator reveal', async () => {
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumAnonymousPlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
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
			})
		).unwrap()
		await core.createPost(bobP, { threadId: thread.id, body: 'Stay strong!' })
		await core.createPost(aliceP, { threadId: thread.id, body: 'Thank you' })

		const enabled = await client(host, alice.id).post('/ext/forum-anonymous/enable', {
			threadId: thread.id,
		})
		expect(enabled.status).toBe(200)
		expect(enabled.body.anonymous).toBe(true)

		// Guest/Bob views thread: authors masked, Alice matches across floor #1 and #3.
		const detail = await client(host, bob.id).get(`/threads/${thread.id}`)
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
		const recent = await client(host).get('/threads')
		expect(recent.body.items[0].author.id).toBe(p1.author.id)

		// Non-moderator cannot reveal real identities; moderator can.
		const denied = await client(host, bob.id).get(
			`/ext/forum-anonymous/reveal?threadId=${thread.id}`,
		)
		expect(denied.status).toBe(403)
		const revealed = await client(host, mod.id).get(
			`/ext/forum-anonymous/reveal?threadId=${thread.id}`,
		)
		expect(revealed.status).toBe(200)
		expect(revealed.body.aliases).toHaveLength(2)
		expect(revealed.body.aliases[0].userId).toBe(alice.id)
		expect(revealed.body.aliases[1].userId).toBe(bob.id)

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

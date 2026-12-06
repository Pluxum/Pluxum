import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumModesPlugin, WIKI_EXT_ID } from '../src'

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
		patch: (path: string, payload: unknown) =>
			send(
				new Request(url(path), {
					method: 'PATCH',
					headers: { ...identity, 'content-type': 'application/json' },
					body: JSON.stringify(payload),
				}),
			),
	}
}

describe('ForumModesPlugin', () => {
	it('allows collaborative edits with revision history when toggled on, and revokes when locked or disabled', async () => {
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumModesPlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
		const aliceP = await core.principalOf(alice.id)
		const adminP = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
		const thread = (
			await core.createThread(aliceP, { categoryId: talk.id, title: 'FAQ', body: 'v1' })
		).unwrap()
		const reply = (await core.createPost(aliceP, { threadId: thread.id, body: 'comment' })).unwrap()

		const openingId: unknown = (await client(host).get(`/threads/${thread.id}`)).body.posts.items[0]
			.id
		if (typeof openingId !== 'string') throw new Error('missing openingId')

		// Bob cannot edit Alice's opening post before Wiki is enabled.
		const before = await client(host, bob.id).patch(`/posts/${openingId}`, { body: 'v2' })
		expect(before.status).toBe(403)

		// Replies cannot become Wiki posts.
		const badReply = await client(host, alice.id).post('/ext/forum-wiki/toggle', {
			postId: reply.id,
			enabled: true,
		})
		expect(badReply.status).toBe(422)

		// Alice enables Wiki on opening post.
		const on = await client(host, alice.id).post('/ext/forum-wiki/toggle', {
			postId: openingId,
			enabled: true,
		})
		expect(on.status).toBe(200)
		expect(on.body.wiki).toBe(true)

		// Now Bob sees `can.edit === true`, can edit, and edit history tracks Bob's revision.
		const detail = await client(host, bob.id).get(`/threads/${thread.id}`)
		expect(detail.body.thread.ext[WIKI_EXT_ID]).toEqual({ wiki: true })
		expect(detail.body.posts.items[0].can.edit).toBe(true)
		expect(detail.body.posts.items[0].ext[WIKI_EXT_ID].wiki).toBe(true)

		const edited = await client(host, bob.id).patch(`/posts/${openingId}`, { body: 'v2 by bob' })
		expect(edited.status).toBe(200)
		const history = await client(host).get(`/posts/${openingId}/history`)
		expect(history.body.versions).toHaveLength(2)
		expect(history.body.versions[1].editor.id).toBe(bob.id)

		// Locking thread freezes Wiki editing.
		;(await core.updateThread(adminP, thread.id, { locked: true })).unwrap()
		const whileLocked = await client(host, bob.id).patch(`/posts/${openingId}`, { body: 'v3' })
		expect(whileLocked.status).toBe(403)
		;(await core.updateThread(adminP, thread.id, { locked: false })).unwrap()

		// Disabling Wiki revokes Bob's edit right.
		const off = await client(host, alice.id).post('/ext/forum-wiki/toggle', {
			postId: openingId,
			enabled: false,
		})
		expect(off.status).toBe(200)
		const afterOff = await client(host, bob.id).patch(`/posts/${openingId}`, { body: 'v4' })
		expect(afterOff.status).toBe(403)
	})
})

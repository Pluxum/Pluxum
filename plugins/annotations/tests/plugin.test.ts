import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ANNOTATIONS_EXT_ID, ForumAnnotationsPlugin } from '../src'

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

describe('ForumAnnotationsPlugin', () => {
	it('creates, verifies, lists, deletes annotations and cleans up on post delete & user removal', async () => {
		const delivered: unknown[] = []
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumAnnotationsPlugin.nodeAddress())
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
		const admin = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
		const thread = (
			await core.createThread(admin, {
				categoryId: talk.id,
				title: 'Design Notes',
				body: 'First **important** sentence here.',
			})
		).unwrap()
		const reply = (
			await core.createPost(admin, { threadId: thread.id, body: 'Second paragraph detail.' })
		).unwrap()

		const detail = await client(host).get(`/threads/${thread.id}`)
		const openingId: unknown = detail.body.posts.items[0].id
		if (typeof openingId !== 'string') throw new Error('missing openingId')

		// Quote that does not match post text is rejected.
		const mismatch = await client(host, bob.id).post('/ext/forum-annotations/create', {
			postId: openingId,
			quoteText: 'not present anywhere',
			body: 'huh',
		})
		expect(mismatch.status).toBe(422)

		// Valid annotation succeeds, increments post ext count, and notifies post author.
		const created = await client(host, bob.id).post('/ext/forum-annotations/create', {
			postId: openingId,
			quoteText: 'important sentence',
			prefix: 'First ',
			suffix: ' here.',
			body: 'Very key point!',
		})
		expect(created.status).toBe(200)
		expect(created.body.quoteText).toBe('important sentence')
		expect(delivered).toHaveLength(1)

		const afterDetail = await client(host, bob.id).get(`/threads/${thread.id}`)
		expect(afterDetail.body.posts.items[0].ext[ANNOTATIONS_EXT_ID]).toEqual({ count: 1 })

		const listed = await client(host, bob.id).get(
			`/ext/forum-annotations/list?threadId=${thread.id}`,
		)
		expect(listed.body.items).toHaveLength(1)
		expect(listed.body.items[0].canDelete).toBe(true)

		// Annotate reply, then delete reply -> annotation disappears.
		const onReply = await client(host, bob.id).post('/ext/forum-annotations/create', {
			postId: reply.id,
			quoteText: 'paragraph detail',
			body: 'Nice detail',
		})
		expect(onReply.status).toBe(200)
		;(await core.deletePost(admin, reply.id)).unwrap()
		const listedAfterPostDelete = await client(host).get(
			`/ext/forum-annotations/list?threadId=${thread.id}`,
		)
		expect(listedAfterPostDelete.body.items).toHaveLength(1)

		// Removing Bob transfers annotation authorship to Ghost.
		;(await core.removeUser(bob.id)).unwrap()
		const afterRemove = await client(host).get(`/ext/forum-annotations/list?threadId=${thread.id}`)
		expect(afterRemove.body.items[0].author.handle).toBe('ghost')

		// Admin can delete remaining annotation.
		const removed = await client(host, adminUser.id).post('/ext/forum-annotations/delete', {
			id: created.body.id,
		})
		expect(removed.status).toBe(200)
		const emptyList = await client(host).get(`/ext/forum-annotations/list?threadId=${thread.id}`)
		expect(emptyList.body.items).toHaveLength(0)
	})
})

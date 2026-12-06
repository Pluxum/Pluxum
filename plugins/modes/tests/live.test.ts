import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumModesPlugin, LIVE_EXT_ID } from '../src'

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

describe('ForumModesPlugin', () => {
	it('streams live replies via bus long-poll and generates an automatic recap on end', async () => {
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
		const adminP = await core.principalOf(adminUser.id)
		const aliceP = await core.principalOf(alice.id)
		const bobP = await core.principalOf(bob.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
		const thread = (
			await core.createThread(aliceP, {
				categoryId: talk.id,
				title: 'Launch Keynote',
				body: 'Welcome!',
			})
		).unwrap()

		const started = await client(host, alice.id).post('/ext/forum-live/start', {
			threadId: thread.id,
		})
		expect(started.status).toBe(200)
		expect(started.body.status).toBe('live')

		const detail = await client(host).get(`/threads/${thread.id}`)
		expect(detail.body.thread.ext[LIVE_EXT_ID].status).toBe('live')

		// Long-poll waits and wakes as soon as Bob posts a live reply.
		const waitingStream = client(host).get(
			`/ext/forum-live/stream?threadId=${thread.id}&afterFloor=1&wait=1`,
		)
		await new Promise((r) => setTimeout(r, 40))
		await core.createPost(bobP, { threadId: thread.id, body: 'Awesome update!' })
		const streamed = await waitingStream
		expect(streamed.status).toBe(200)
		expect(streamed.body.posts).toHaveLength(1)
		expect(streamed.body.posts[0].authorDisplayName).toBe('Bob')

		// End live -> generates recap post.
		const ended = await client(host, alice.id).post('/ext/forum-live/end', {
			threadId: thread.id,
		})
		expect(ended.status).toBe(200)
		expect(ended.body.status).toBe('ended')
		expect(typeof ended.body.recapPostId).toBe('string')

		const afterEnd = await client(host).get(`/threads/${thread.id}`)
		expect(afterEnd.body.thread.ext[LIVE_EXT_ID].status).toBe('ended')
		const lastPost = afterEnd.body.posts.items.at(-1)
		expect(lastPost.id).toBe(ended.body.recapPostId)
		expect(lastPost.bodyHtml).toContain('现场回顾纪要')
	})
})

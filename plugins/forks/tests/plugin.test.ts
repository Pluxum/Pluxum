import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { FORKS_EXT_ID, ForumForksPlugin } from '../src'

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

describe('ForumForksPlugin', () => {
	it('forks a post into a new thread with bidirectional visibility-filtered links and edges', async () => {
		const delivered: unknown[] = []
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumForksPlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const forksPlugin = host.require(ForumForksPlugin.nodeAddress())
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
		const forked = await client(host, bob.id).post('/ext/forum-forks/create', {
			postId: reply.id,
			categoryId: talk.id,
			title: 'Tooling Deep Dive',
			body: 'Continuing here.',
			includeQuote: true,
		})
		expect(forked.status).toBe(200)
		expect(delivered).toHaveLength(1)

		// Admin forks opening post into private board `secret`.
		const opening = (await client(host).get(`/threads/${original.id}`)).body.posts.items[0]
		const secretFork = await client(host, adminUser.id).post('/ext/forum-forks/create', {
			postId: opening.id,
			categoryId: secret.id,
			title: 'Internal Review',
		})
		expect(secretFork.status).toBe(200)

		// Guest sees only public fork on original thread, while admin sees both.
		const guestOriginal = (await client(host).get(`/threads/${original.id}`)).body
		expect(guestOriginal.thread.ext[FORKS_EXT_ID]).toEqual({ forkedToCount: 1 })
		expect(guestOriginal.posts.items[1].ext[FORKS_EXT_ID].forkedTo).toHaveLength(1)
		expect(guestOriginal.posts.items[0].ext[FORKS_EXT_ID]).toBeUndefined()

		const guestForked = (await client(host).get(`/threads/${forked.body.threadId}`)).body
		expect(guestForked.thread.ext[FORKS_EXT_ID].forkedFrom.title).toBe('Main Topic')
		expect(guestForked.thread.ext[FORKS_EXT_ID].forkedFrom.postNumber).toBe(2)

		const edges = await forksPlugin.listEdges()
		expect(edges).toHaveLength(2)

		// Deleting target thread deletes fork link.
		;(await core.deleteThread(admin, forked.body.threadId)).unwrap()
		expect(await forksPlugin.listEdges()).toHaveLength(1)
	})
})

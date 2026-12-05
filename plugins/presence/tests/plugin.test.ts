import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForumPresencePlugin, TYPING_TTL_MS, VIEWER_TTL_MS } from '../src'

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

afterEach(() => {
	vi.useRealTimers()
})

describe('ForumPresencePlugin', () => {
	it('tracks distinct viewers, typing indicators, TTL expiry, and private board visibility', async () => {
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumPresencePlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const memberUser = (
			await core.ensureUser({ subject: 'test:member', displayName: 'Alice' })
		).unwrap()
		const admin = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
		const secret = (await core.createCategory(admin, { name: 'Secret', slug: 'secret' })).unwrap()
		const secretThread = (
			await core.createThread(admin, { categoryId: secret.id, title: 'Hidden', body: 'Secret' })
		).unwrap()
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

		const thread = (
			await core.createThread(admin, { categoryId: talk.id, title: 'Live', body: 'Hello' })
		).unwrap()

		// Guest cannot see secret thread presence.
		const denied = await client(host).get(`/ext/forum-presence/state?threadId=${secretThread.id}`)
		expect(denied.status).toBe(404)

		// Two tabs of the same member count once; guest counts separately and cannot type.
		const p1 = await client(host, memberUser.id).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'tab-1',
			typing: true,
		})
		expect(p1.status).toBe(200)
		expect(p1.body.viewers).toBe(1)
		expect(p1.body.typers).toHaveLength(1)
		expect(p1.body.typers[0]?.displayName).toBe('Alice')

		const p2 = await client(host, memberUser.id).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'tab-2',
		})
		expect(p2.body.viewers).toBe(1)

		const g1 = await client(host).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'guest-1',
			typing: true,
		})
		expect(g1.body.viewers).toBe(2)
		expect(g1.body.typers).toHaveLength(1)

		// Long-poll wakes up immediately when another user pings.
		const waiting = client(host).get(
			`/ext/forum-presence/state?threadId=${thread.id}&wait=5&version=${g1.body.version}`,
		)
		await new Promise((resolve) => setTimeout(resolve, 40))
		await client(host, memberUser.id).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'tab-1',
			typing: false,
		})
		const woken = await waiting
		expect(woken.status).toBe(200)
		expect(woken.body.typers).toHaveLength(0)

		// Viewer and typer TTL expiry via fake timers.
		vi.useFakeTimers({ toFake: ['Date'] })
		await client(host, memberUser.id).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'tab-1',
			typing: true,
		})
		vi.setSystemTime(Date.now() + TYPING_TTL_MS + 1000)
		const afterTyping = await client(host).get(`/ext/forum-presence/state?threadId=${thread.id}`)
		expect(afterTyping.body.typers).toHaveLength(0)
		expect(afterTyping.body.viewers).toBe(2)

		vi.setSystemTime(Date.now() + VIEWER_TTL_MS + 1000)
		const afterView = await client(host).get(`/ext/forum-presence/state?threadId=${thread.id}`)
		expect(afterView.body.viewers).toBe(0)
	})
})

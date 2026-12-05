import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadDetailDto } from '@pluxum/domain'
import { ForumRevivePlugin, REVIVE_EXT_ID } from '../src'

/** Stand-in identity provider: the `x-test-user` header names the account a request acts as. */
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
		// Parsed JSON stays untyped here; each test states the shape it expects.
		const body = text ? JSON.parse(text) : undefined
		return { status: response.status, body }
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

describe('ForumRevivePlugin', () => {
	it('marks the reply that wakes a long-sleeping thread, and the thread while it is recent', async () => {
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumRevivePlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const admin = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
		const thread = (
			await core.createThread(admin, { categoryId: talk.id, title: 'Old', body: 'x' })
		).unwrap()
		const soon = (await core.createPost(admin, { threadId: thread.id, body: 'soon' })).unwrap()

		// The next reply comes 200 days later (the threshold is 180).
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.now() + 200 * 86_400_000)
		const late = (await core.createPost(admin, { threadId: thread.id, body: 'late' })).unwrap()

		const page = await client(host).get(`/threads/${thread.id}`)
		const detail: ThreadDetailDto = page.body
		const extOf = (id: string) =>
			detail.posts.items.find((post) => post.id === id)?.ext[REVIVE_EXT_ID]
		expect(extOf(soon.id)).toBeUndefined()
		expect(extOf(late.id)).toEqual({ dormantDays: 200 })
		expect(detail.thread.ext[REVIVE_EXT_ID]).toMatchObject({ dormantDays: 200 })

		// A week and a day on, the tag is gone; the divider stays.
		vi.setSystemTime(Date.now() + 8 * 86_400_000)
		const later: ThreadDetailDto = (await client(host).get(`/threads/${thread.id}`)).body
		expect(later.thread.ext[REVIVE_EXT_ID]).toBeUndefined()
		expect(later.posts.items.find((post) => post.id === late.id)?.ext[REVIVE_EXT_ID]).toEqual({
			dormantDays: 200,
		})
	})
})

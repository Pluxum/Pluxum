import { ForumApiPlugin } from '@pluxum/api'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForumPresencePlugin, TYPING_TTL_MS, VIEWER_TTL_MS } from '../src'

class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const fake = {
			authenticate: (request: Request): Promise<Authentication> => {
				const userId = request.headers.get('x-test-user')
				return Promise.resolve(
					userId === null ? { status: 'guest' } : { status: 'authenticated', userId },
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
	const send = async (path: string, init?: RequestInit) => {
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

afterEach(() => {
	vi.useRealTimers()
})

describe('ForumPresencePlugin', () => {
	it('tracks distinct viewers, typing indicators, TTL expiry, and private board visibility', async () => {
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumPresencePlugin)
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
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
		const denied = await client(harness).get(
			`/ext/forum-presence/state?threadId=${secretThread.id}`,
		)
		expect(denied.status).toBe(404)

		// Two tabs of the same member count once; guest counts separately and cannot type.
		const p1 = await client(harness, memberUser.id).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'tab-1',
			typing: true,
		})
		expect(p1.status).toBe(200)
		expect(p1.body.viewers).toBe(1)
		expect(p1.body.typers).toHaveLength(1)
		expect(p1.body.typers[0]?.displayName).toBe('Alice')

		const p2 = await client(harness, memberUser.id).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'tab-2',
		})
		expect(p2.body.viewers).toBe(1)

		const g1 = await client(harness).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'guest-1',
			typing: true,
		})
		expect(g1.body.viewers).toBe(2)
		expect(g1.body.typers).toHaveLength(1)

		// Long-poll wakes up immediately when another user pings.
		const waiting = client(harness).get(
			`/ext/forum-presence/state?threadId=${thread.id}&wait=5&version=${g1.body.version}`,
		)
		await new Promise((resolve) => setTimeout(resolve, 40))
		await client(harness, memberUser.id).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'tab-1',
			typing: false,
		})
		const woken = await waiting
		expect(woken.status).toBe(200)
		expect(woken.body.typers).toHaveLength(0)

		// Viewer and typer TTL expiry via fake timers.
		vi.useFakeTimers({ toFake: ['Date'] })
		await client(harness, memberUser.id).post('/ext/forum-presence/ping', {
			threadId: thread.id,
			clientId: 'tab-1',
			typing: true,
		})
		vi.setSystemTime(Date.now() + TYPING_TTL_MS + 1000)
		const afterTyping = await client(harness).get(`/ext/forum-presence/state?threadId=${thread.id}`)
		expect(afterTyping.body.typers).toHaveLength(0)
		expect(afterTyping.body.viewers).toBe(2)

		vi.setSystemTime(Date.now() + VIEWER_TTL_MS + 1000)
		const afterView = await client(harness).get(`/ext/forum-presence/state?threadId=${thread.id}`)
		expect(afterView.body.viewers).toBe(0)
	})
})

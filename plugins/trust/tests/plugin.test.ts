import { ForumApiPlugin } from '@pluxum/api'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { ForumPostsPlugin, POSTS_MIGRATIONS_DIR } from '@pluxum/posts'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import { ForumTrustPlugin, TRUST_EXT_ID, TRUST_MIGRATIONS_DIR } from '../src'

class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const fake = {
			authenticate: (request: Request): Promise<Authentication> => {
				const user = request.headers.get('x-test-user')
				return Promise.resolve(
					user === null ? { status: 'guest' } : { status: 'authenticated', userId: user },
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
	const send = async (path: string, init: RequestInit = {}) => {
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

describe('ForumTrustPlugin', () => {
	it('blocks TL0 external links & hourly flood, and unlocks via heartbeat or admin pin', async () => {
		const delivered: unknown[] = []
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
		harness.register(ForumTrustPlugin, { migrations: TRUST_MIGRATIONS_DIR })
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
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
		await client(harness, bob.id).post('/ext/forum-trust/heartbeat', {
			threadId: seed.id,
			seconds: 60,
		})
		await client(harness, bob.id).post('/ext/forum-trust/heartbeat', {
			threadId: t2.id,
			seconds: 60,
		})
		const promoted = await client(harness, bob.id).post('/ext/forum-trust/heartbeat', {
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
		const forbiddenOverride = await client(harness, bob.id).post('/ext/forum-trust/set-level', {
			userId: alice.id,
			level: 3,
		})
		expect(forbiddenOverride.status).toBe(403)
		const adminOverride = await client(harness, adminUser.id).post('/ext/forum-trust/set-level', {
			userId: alice.id,
			level: 3,
		})
		expect(adminOverride.status).toBe(200)
		expect(adminOverride.body.level).toBe(3)
	})
})

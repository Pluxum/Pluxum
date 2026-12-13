import { ForumApiPlugin } from '@pluxum/api'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import { FORKS_EXT_ID, FORKS_MIGRATIONS_DIR, ForumForksPlugin } from '../src'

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

describe('ForumForksPlugin', () => {
	it('forks a post into a new thread with bidirectional visibility-filtered links and edges', async () => {
		const delivered: unknown[] = []
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumForksPlugin, { migrations: FORKS_MIGRATIONS_DIR })
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		const forksService = harness.runtime.getService('forks')
		if (!forksService) throw new Error('the forks service is not active')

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
		const forked = await client(harness, bob.id).post('/ext/forum-forks/create', {
			postId: reply.id,
			categoryId: talk.id,
			title: 'Tooling Deep Dive',
			body: 'Continuing here.',
			includeQuote: true,
		})
		expect(forked.status).toBe(200)
		expect(delivered).toHaveLength(1)

		// Admin forks opening post into private board `secret`.
		const opening = (await client(harness).get(`/threads/${original.id}`)).body.posts.items[0]
		const secretFork = await client(harness, adminUser.id).post('/ext/forum-forks/create', {
			postId: opening.id,
			categoryId: secret.id,
			title: 'Internal Review',
		})
		expect(secretFork.status).toBe(200)

		// Guest sees only public fork on original thread, while admin sees both.
		const guestOriginal = (await client(harness).get(`/threads/${original.id}`)).body
		expect(guestOriginal.thread.ext[FORKS_EXT_ID]).toEqual({ forkedToCount: 1 })
		expect(guestOriginal.posts.items[1].ext[FORKS_EXT_ID].forkedTo).toHaveLength(1)
		expect(guestOriginal.posts.items[0].ext[FORKS_EXT_ID]).toBeUndefined()

		const guestForked = (await client(harness).get(`/threads/${forked.body.threadId}`)).body
		expect(guestForked.thread.ext[FORKS_EXT_ID].forkedFrom.title).toBe('Main Topic')
		expect(guestForked.thread.ext[FORKS_EXT_ID].forkedFrom.postNumber).toBe(2)

		const edges = await forksService.listEdges()
		expect(edges).toHaveLength(2)

		// Deleting target thread deletes fork link.
		;(await core.deleteThread(admin, forked.body.threadId)).unwrap()
		expect(await forksService.listEdges()).toHaveLength(1)
	})
})

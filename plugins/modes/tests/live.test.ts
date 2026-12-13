import { ForumApiPlugin } from '@pluxum/api'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import { ForumModesPlugin, LIVE_EXT_ID, MODES_MIGRATIONS_DIR } from '../src'

class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const fake = {
			authenticate: (request: Request): Promise<Authentication> => {
				const user = request.headers.get('x-test-user')
				return Promise.resolve(
					user === null ? { status: 'guest' } : { status: 'authenticated', userId: user },
				)
			},
			allowsOrigin: () => true,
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

describe('ForumModesPlugin (live)', () => {
	it('streams live replies via bus long-poll and generates an automatic recap on end', async () => {
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumModesPlugin, { migrations: MODES_MIGRATIONS_DIR })
		await harness.runtime.startAll()
		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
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

		const started = await client(harness, alice.id).post('/ext/forum-live/start', {
			threadId: thread.id,
		})
		expect(started.status).toBe(200)
		expect(started.body.status).toBe('live')

		const detail = await client(harness).get(`/threads/${thread.id}`)
		expect(detail.body.thread.ext[LIVE_EXT_ID].status).toBe('live')

		// Long-poll waits and wakes as soon as Bob posts a live reply.
		const waitingStream = client(harness).get(
			`/ext/forum-live/stream?threadId=${thread.id}&afterFloor=1&wait=1`,
		)
		await new Promise((r) => setTimeout(r, 40))
		await core.createPost(bobP, { threadId: thread.id, body: 'Awesome update!' })
		const streamed = await waitingStream
		expect(streamed.status).toBe(200)
		expect(streamed.body.posts).toHaveLength(1)
		expect(streamed.body.posts[0].authorDisplayName).toBe('Bob')

		// End live -> generates recap post.
		const ended = await client(harness, alice.id).post('/ext/forum-live/end', {
			threadId: thread.id,
		})
		expect(ended.status).toBe(200)
		expect(ended.body.status).toBe('ended')
		expect(typeof ended.body.recapPostId).toBe('string')

		const afterEnd = await client(harness).get(`/threads/${thread.id}`)
		expect(afterEnd.body.thread.ext[LIVE_EXT_ID].status).toBe('ended')
		const lastPost = afterEnd.body.posts.items.at(-1)
		expect(lastPost.id).toBe(ended.body.recapPostId)
		expect(lastPost.bodyHtml).toContain('现场回顾纪要')
	})
})

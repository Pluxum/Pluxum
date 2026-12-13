import type { Authentication, ForumAuth } from '@pluxum/auth'
import { ForumApiPlugin } from '@pluxum/api'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import {
	ANNOTATIONS_EXT_ID,
	ANNOTATIONS_MIGRATIONS_DIR,
	ForumAnnotationsPlugin,
} from '../src/index.ts'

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

describe('ForumAnnotationsPlugin', () => {
	it('creates, verifies, lists, deletes annotations and cleans up on post delete & user removal', async () => {
		const delivered: unknown[] = []
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumAnnotationsPlugin, { migrations: ANNOTATIONS_MIGRATIONS_DIR })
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

		const detail = await client(harness).get(`/threads/${thread.id}`)
		const openingId: unknown = detail.body.posts.items[0].id
		if (typeof openingId !== 'string') throw new Error('missing openingId')

		// Quote that does not match post text is rejected.
		const mismatch = await client(harness, bob.id).post('/ext/forum-annotations/create', {
			postId: openingId,
			quoteText: 'not present anywhere',
			body: 'huh',
		})
		expect(mismatch.status).toBe(422)

		// Valid annotation succeeds, increments post ext count, and notifies post author.
		const created = await client(harness, bob.id).post('/ext/forum-annotations/create', {
			postId: openingId,
			quoteText: 'important sentence',
			prefix: 'First ',
			suffix: ' here.',
			body: 'Very key point!',
		})
		expect(created.status).toBe(200)
		expect(created.body.quoteText).toBe('important sentence')
		expect(delivered).toHaveLength(1)

		const afterDetail = await client(harness, bob.id).get(`/threads/${thread.id}`)
		expect(afterDetail.body.posts.items[0].ext[ANNOTATIONS_EXT_ID]).toEqual({ count: 1 })

		const listed = await client(harness, bob.id).get(
			`/ext/forum-annotations/list?threadId=${thread.id}`,
		)
		expect(listed.body.items).toHaveLength(1)
		expect(listed.body.items[0].canDelete).toBe(true)

		// Annotate reply, then delete reply -> annotation disappears.
		const onReply = await client(harness, bob.id).post('/ext/forum-annotations/create', {
			postId: reply.id,
			quoteText: 'paragraph detail',
			body: 'Nice detail',
		})
		expect(onReply.status).toBe(200)
		;(await core.deletePost(admin, reply.id)).unwrap()
		const listedAfterPostDelete = await client(harness).get(
			`/ext/forum-annotations/list?threadId=${thread.id}`,
		)
		expect(listedAfterPostDelete.body.items).toHaveLength(1)

		// Removing Bob transfers annotation authorship to Ghost.
		;(await core.removeUser(bob.id)).unwrap()
		const afterRemove = await client(harness).get(
			`/ext/forum-annotations/list?threadId=${thread.id}`,
		)
		expect(afterRemove.body.items[0].author.handle).toBe('ghost')

		// Admin can delete remaining annotation.
		const removed = await client(harness, adminUser.id).post('/ext/forum-annotations/delete', {
			id: created.body.id,
		})
		expect(removed.status).toBe(200)
		const emptyList = await client(harness).get(`/ext/forum-annotations/list?threadId=${thread.id}`)
		expect(emptyList.body.items).toHaveLength(0)
	})
})

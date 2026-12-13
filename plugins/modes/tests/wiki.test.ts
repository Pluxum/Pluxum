import { ForumApiPlugin } from '@pluxum/api'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import { ForumModesPlugin, MODES_MIGRATIONS_DIR, WIKI_EXT_ID } from '../src'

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
		patch: (path: string, payload: unknown) =>
			send(path, {
				method: 'PATCH',
				headers: { ...identity, 'content-type': 'application/json' },
				body: JSON.stringify(payload),
			}),
	}
}

describe('ForumModesPlugin (wiki)', () => {
	it('allows collaborative edits with revision history when toggled on, and revokes when locked or disabled', async () => {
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
		const aliceP = await core.principalOf(alice.id)
		const adminP = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
		const thread = (
			await core.createThread(aliceP, { categoryId: talk.id, title: 'FAQ', body: 'v1' })
		).unwrap()
		const reply = (await core.createPost(aliceP, { threadId: thread.id, body: 'comment' })).unwrap()

		const openingId: unknown = (await client(harness).get(`/threads/${thread.id}`)).body.posts
			.items[0].id
		if (typeof openingId !== 'string') throw new Error('missing openingId')

		// Bob cannot edit Alice's opening post before Wiki is enabled.
		const before = await client(harness, bob.id).patch(`/posts/${openingId}`, { body: 'v2' })
		expect(before.status).toBe(403)

		// Replies cannot become Wiki posts.
		const badReply = await client(harness, alice.id).post('/ext/forum-wiki/toggle', {
			postId: reply.id,
			enabled: true,
		})
		expect(badReply.status).toBe(422)

		// Alice enables Wiki on opening post.
		const on = await client(harness, alice.id).post('/ext/forum-wiki/toggle', {
			postId: openingId,
			enabled: true,
		})
		expect(on.status).toBe(200)
		expect(on.body.wiki).toBe(true)

		// Now Bob sees `can.edit === true`, can edit, and edit history tracks Bob's revision.
		const detail = await client(harness, bob.id).get(`/threads/${thread.id}`)
		expect(detail.body.thread.ext[WIKI_EXT_ID]).toEqual({ wiki: true })
		expect(detail.body.posts.items[0].can.edit).toBe(true)
		expect(detail.body.posts.items[0].ext[WIKI_EXT_ID].wiki).toBe(true)

		const edited = await client(harness, bob.id).patch(`/posts/${openingId}`, {
			body: 'v2 by bob',
		})
		expect(edited.status).toBe(200)
		const history = await client(harness).get(`/posts/${openingId}/history`)
		expect(history.body.versions).toHaveLength(2)
		expect(history.body.versions[1].editor.id).toBe(bob.id)

		// Locking thread freezes Wiki editing.
		;(await core.updateThread(adminP, thread.id, { locked: true })).unwrap()
		const whileLocked = await client(harness, bob.id).patch(`/posts/${openingId}`, { body: 'v3' })
		expect(whileLocked.status).toBe(403)
		;(await core.updateThread(adminP, thread.id, { locked: false })).unwrap()

		// Disabling Wiki revokes Bob's edit right.
		const off = await client(harness, alice.id).post('/ext/forum-wiki/toggle', {
			postId: openingId,
			enabled: false,
		})
		expect(off.status).toBe(200)
		const afterOff = await client(harness, bob.id).patch(`/posts/${openingId}`, { body: 'v4' })
		expect(afterOff.status).toBe(403)
	})
})

import { ForumApiPlugin } from '@pluxum/api'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import type { ForumNotification, RecentThreadsDto } from '@pluxum/domain'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import { FOLLOWS_EXT_ID, FOLLOWS_MIGRATIONS_DIR, followNoticeId, ForumFollowsPlugin } from '../src'

/** Stand-in identity provider: the `x-test-user` header names the account a request acts as. */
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
	const send = async (path: string, init: RequestInit = {}) => {
		const response = await harness.request(`/api/forum${path}`, init)
		const text = await response.text()
		// Parsed JSON stays untyped here; each test states the shape it expects.
		const body = text ? JSON.parse(text) : undefined
		return { status: response.status, body }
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

const EXT = `/ext/${FOLLOWS_EXT_ID}`

/**
 * Three members and two categories: Alice writes in General, Bob in Off-topic, Carol in both,
 * and Bob posts a note.
 */
async function setUp() {
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumFollowsPlugin, { migrations: FOLLOWS_MIGRATIONS_DIR })
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')

	const delivered: ForumNotification[] = []
	core.registerNotificationChannel({
		id: 'test.collect',
		deliver: (notification) => {
			delivered.push(notification)
		},
	})

	const adminUser = (
		await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
	).unwrap()
	;(await core.grantRole(adminUser.id, 'admin')).unwrap()
	const admin = await core.principalOf(adminUser.id)
	const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
	const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
	const carol = (await core.ensureUser({ subject: 'test:carol', displayName: 'Carol' })).unwrap()
	const general = (await core.createCategory(admin, { name: 'General', slug: 'general' })).unwrap()
	const offTopic = (await core.createCategory(admin, { name: 'Off', slug: 'off' })).unwrap()
	const post = async (userId: string, categoryId: string, title: string) =>
		(
			await core.createThread(await core.principalOf(userId), {
				categoryId,
				title,
				body: `${title} body`,
			})
		).unwrap()
	const byAlice = await post(alice.id, general.id, 'Alice in General')
	const byBob = await post(bob.id, offTopic.id, 'Bob in Off')
	const byCarol = await post(carol.id, offTopic.id, 'Carol in Off')
	const stream = await core.streamFor(await core.principalOf(bob.id))
	const note = await post(bob.id, stream?.category.id ?? '', '')
	/** Titles (notes: `note`) of the 「关注」 feed as `userId` sees it. */
	const feed = async (userId?: string) => {
		const { status, body } = await client(harness, userId).get('/threads?scope=following')
		expect(status).toBe(200)
		const page: RecentThreadsDto = body
		return page.items.map((item) => (item.kind === 'note' ? 'note' : item.title)).toSorted()
	}
	return {
		harness,
		core,
		admin,
		alice,
		bob,
		carol,
		general,
		offTopic,
		byAlice,
		byBob,
		byCarol,
		note,
		delivered,
		feed,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

describe('ForumFollowsPlugin', () => {
	it('builds the following feed from people and categories', async () => {
		await using ctx = await setUp()
		const { harness, alice, bob, offTopic, feed } = ctx
		const asAlice = client(harness, alice.id)

		// Following nothing yet: only one's own threads.
		expect(await feed(alice.id)).toEqual(['Alice in General'])
		expect(await feed()).toEqual([])

		expect(await asAlice.post(`${EXT}/follow`, { kind: 'user', id: bob.id, on: true })).toEqual({
			status: 200,
			body: { kind: 'user', id: bob.id, followed: true, followers: 1 },
		})
		expect(await feed(alice.id)).toEqual(['Alice in General', 'Bob in Off', 'note'])

		// A category by its slug works as well as by its ID.
		expect(
			(await asAlice.post(`${EXT}/follow`, { kind: 'category', id: 'off', on: true })).body,
		).toEqual({ kind: 'category', id: offTopic.id, followed: true, followers: 1 })
		expect(await feed(alice.id)).toEqual(['Alice in General', 'Bob in Off', 'Carol in Off', 'note'])

		await asAlice.post(`${EXT}/follow`, { kind: 'user', id: bob.id, on: false })
		// Bob's thread stays through the category; his note goes.
		expect(await feed(alice.id)).toEqual(['Alice in General', 'Bob in Off', 'Carol in Off'])
	})

	it('refuses guests, oneself, unknown targets and hidden categories', async () => {
		await using ctx = await setUp()
		const { harness, core, alice, general } = ctx
		const asAlice = client(harness, alice.id)

		expect(
			(await client(harness).post(`${EXT}/follow`, { kind: 'user', id: alice.id, on: true }))
				.status,
		).toBe(401)
		expect(
			(await asAlice.post(`${EXT}/follow`, { kind: 'user', id: alice.id, on: true })).status,
		).toBe(422)
		expect(
			(await asAlice.post(`${EXT}/follow`, { kind: 'group', id: alice.id, on: true })).status,
		).toBe(422)
		expect(
			(await asAlice.post(`${EXT}/follow`, { kind: 'user', id: 'nobody', on: true })).status,
		).toBe(404)

		const dispose = core.registerPermissionPolicy({
			id: 'test.hide-general',
			evaluate: ({ action, resource }) =>
				action === 'category.view' && resource.categoryId === general.id ? 'deny' : 'abstain',
		})
		expect(
			(await asAlice.post(`${EXT}/follow`, { kind: 'category', id: general.id, on: true })).status,
		).toBe(404)
		dispose()
	})

	it('notifies the person followed once per follower, unless they switched it off', async () => {
		await using ctx = await setUp()
		const { harness, alice, bob, carol, delivered } = ctx
		const follow = (from: string, to: string, on: boolean) =>
			client(harness, from).post(`${EXT}/follow`, { kind: 'user', id: to, on })

		await follow(alice.id, bob.id, true)
		await follow(alice.id, bob.id, true)
		expect(delivered).toEqual([
			expect.objectContaining({
				id: followNoticeId(alice.id, bob.id),
				recipientId: bob.id,
				kind: 'user.followed',
				title: 'Alice 关注了你',
				path: `/u/${alice.handle}`,
			}),
		])
		// Following again after unfollowing sends a notice with the same ID, which the inbox keeps once.
		await follow(alice.id, bob.id, false)
		await follow(alice.id, bob.id, true)
		expect(new Set(delivered.map((notice) => notice.id)).size).toBe(1)

		const asBob = client(harness, bob.id)
		expect((await asBob.get(`${EXT}/settings`)).body).toEqual({ notify: true })
		expect((await asBob.post(`${EXT}/preference`, { notify: false })).body).toEqual({
			notify: false,
		})
		expect((await asBob.get(`${EXT}/settings`)).body).toEqual({ notify: false })
		delivered.length = 0
		await follow(carol.id, bob.id, true)
		expect(delivered).toEqual([])
	})
})

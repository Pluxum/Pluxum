import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { BasePlugin, Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import type { ForumNotification } from '@pluxum/domain'
import { COLLECTIONS_EXT_ID, ForumCollectionsPlugin } from '../src'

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

const delivered: ForumNotification[] = []

/** Collects what the core delivers, standing in for the inbox. */
@Plugin()
class CollectingChannelPlugin extends BasePlugin {
	constructor(private readonly core: ForumCorePlugin) {
		super()
	}

	protected override init(): void {
		this.ctx.effects.defer(
			this.core.registerNotificationChannel({
				id: 'test.collect',
				deliver: (notification) => {
					delivered.push(notification)
				},
			}),
		)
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

const EXT = `/ext/${COLLECTIONS_EXT_ID}`

async function setUp(host: Host) {
	delivered.length = 0
	await host.commit((change) => {
		change.start(ForumCorePlugin.nodeAddress())
		change.start(FakeAuth.nodeAddress())
		change.start(ForumApiPlugin.nodeAddress())
		change.start(CollectingChannelPlugin.nodeAddress())
		change.start(ForumCollectionsPlugin.nodeAddress())
	})
	const core = host.require(ForumCorePlugin.nodeAddress())
	const adminUser = (
		await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
	).unwrap()
	;(await core.grantRole(adminUser.id, 'admin')).unwrap()
	const admin = await core.principalOf(adminUser.id)
	const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
	const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
	const talk = (await core.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
	const staff = (await core.createCategory(admin, { name: 'Staff', slug: 'staff' })).unwrap()
	// Moderators and up only: guests and members are denied, moderators are explicitly allowed.
	;(
		await core.setRoleGrantsBatch(admin, [
			{
				roleId: 'guest',
				change: { node: 'category.view', categoryId: staff.id, value: false },
			},
			{
				roleId: 'member',
				change: { node: 'category.view', categoryId: staff.id, value: false },
			},
			{
				roleId: 'moderator',
				change: { node: 'category.view', categoryId: staff.id, value: true },
			},
		])
	).unwrap()
	const thread = async (title: string, categoryId = talk.id) =>
		(await core.createThread(admin, { categoryId, title, body: 'x' })).unwrap()
	return { core, admin, adminUser, alice, bob, talk, staff, thread }
}

describe('ForumCollectionsPlugin', () => {
	it('keeps public and private collections, shows each reader what they may see, and tells followers', async () => {
		await using host = await createHost()
		const { core, admin, adminUser, alice, bob, staff, thread } = await setUp(host)
		const asAlice = client(host, alice.id)
		const asBob = client(host, bob.id)
		const guest = client(host)
		const one = await thread('One')
		const two = await thread('Two')
		const secret = await thread('Secret', staff.id)

		const created = await asAlice.post(`${EXT}/create`, { name: '  好  文 ', threadId: one.id })
		expect(created.status).toBe(200)
		expect(created.body).toMatchObject({ name: '好 文', public: true, items: 1 })
		const id: string = created.body.id
		const hidden = (await asAlice.post(`${EXT}/create`, { name: '私藏', public: false })).body.id
		expect((await asAlice.post(`${EXT}/create`, { name: ' ' })).status).toBe(422)
		// Alice cannot see the staff thread, so she cannot save it.
		expect(
			(await asAlice.post(`${EXT}/save`, { collectionId: id, threadId: secret.id, on: true }))
				.status,
		).toBe(404)
		// Nor can Bob put anything in Alice's collection.
		expect(
			(await asBob.post(`${EXT}/save`, { collectionId: id, threadId: two.id, on: true })).status,
		).toBe(404)

		expect((await asBob.post(`${EXT}/follow`, { id, on: true })).body).toEqual({
			id,
			followed: true,
			followers: 1,
		})
		expect((await asBob.post(`${EXT}/follow`, { id: hidden, on: true })).status).toBe(404)
		expect((await asAlice.post(`${EXT}/follow`, { id, on: true })).status).toBe(422)

		expect(
			(await asAlice.post(`${EXT}/save`, { collectionId: id, threadId: two.id, on: true })).body,
		).toEqual({ id, contains: true, items: 2 })
		// Saved again after taking it out: still one notice.
		await asAlice.post(`${EXT}/save`, { collectionId: id, threadId: two.id, on: false })
		await asAlice.post(`${EXT}/save`, { collectionId: id, threadId: two.id, on: true })
		const notices = delivered.filter((notice) => notice.kind === 'collection.updated')
		expect(new Set(notices.map((notice) => notice.id)).size).toBe(1)
		expect(notices[0]).toMatchObject({
			recipientId: bob.id,
			threadId: two.id,
			path: `/collections/${id}`,
			titleKey: 'notice.collection',
		})

		const page = await guest.get(`${EXT}/get?id=${id}`)
		expect(page.status).toBe(200)
		expect(page.body.items.map((item: { title: string }) => item.title)).toEqual(['Two', 'One'])
		expect(page.body.collection).toMatchObject({
			items: 2,
			followers: 1,
			mine: false,
			followed: false,
		})
		expect((await guest.get(`${EXT}/get?id=${hidden}`)).status).toBe(404)
		expect((await asAlice.get(`${EXT}/get?id=${hidden}`)).status).toBe(200)
		expect((await guest.get(`${EXT}/of-user?user=${alice.id}`)).body.items).toHaveLength(1)
		expect((await asAlice.get(`${EXT}/of-user?user=${alice.id}`)).body.items).toHaveLength(2)
		expect((await asAlice.get(`${EXT}/mine?threadId=${one.id}`)).body.items).toEqual([
			expect.objectContaining({ id, contains: true }),
			expect.objectContaining({ id: hidden, contains: false }),
		])

		// A thread moved where only staff look leaves the page; a deleted one leaves the collection.
		;(await core.updateThread(admin, two.ref, { categoryId: staff.id })).unwrap()
		expect((await guest.get(`${EXT}/get?id=${id}`)).body.total).toBe(1)
		expect((await client(host, adminUser.id).get(`${EXT}/get?id=${id}`)).body.total).toBe(2)
		;(await core.deleteThread(admin, one.ref)).unwrap()
		expect((await guest.get(`${EXT}/get?id=${id}`)).body.collection.items).toBe(1)

		expect((await asBob.post(`${EXT}/delete`, { id })).status).toBe(404)
		expect((await asAlice.post(`${EXT}/delete`, { id })).body).toEqual({ id, deleted: true })
		expect((await guest.get(`${EXT}/get?id=${id}`)).status).toBe(404)
	})

	it('denies collection creation when collections.create is revoked', async () => {
		await using host = await createHost()
		const { core, admin, alice, thread } = await setUp(host)
		const one = await thread('One')
		;(
			await core.setRoleGrant(admin, 'member', {
				node: 'collections.create',
				categoryId: null,
				value: false,
			})
		).unwrap()
		const denied = await client(host, alice.id).post(`${EXT}/create`, {
			name: 'Blocked',
			threadId: one.id,
		})
		expect(denied.status).toBe(403)
	})
})

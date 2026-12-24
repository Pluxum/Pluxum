import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import type { ForumNotification } from '@pluxum/domain'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { describe, expect, it, vi } from 'vitest'
import {
	ForumMessagesPlugin,
	GROUP_MEMBERS_MAX,
	MESSAGES_EXT_ID,
	MESSAGES_MIGRATIONS_DIR,
} from '../../src/index.ts'

const FakeAuth = createFakeAuthPlugin()

const EXT = `/ext/${MESSAGES_EXT_ID}`

async function setUp() {
	const delivered: ForumNotification[] = []
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumMessagesPlugin, { migrations: MESSAGES_MIGRATIONS_DIR })
	await harness.runtime.startAll()

	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
	core.registerNotificationChannel({
		id: 'test.collect',
		deliver: (notification) => {
			delivered.push(notification)
		},
	})

	const make = async (name: string) =>
		(await core.ensureUser({ subject: `test:${name}`, displayName: name })).unwrap()
	const admin = await make('Admin')
	;(await core.grantRole(admin.id, 'admin')).unwrap()
	const alice = await make('Alice')
	const bob = await make('Bob')
	const carol = await make('Carol')
	return {
		harness,
		core,
		delivered,
		admin,
		alice,
		bob,
		carol,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

describe('ForumMessagesPlugin', () => {
	it('keeps one conversation per pair, with unread counts and reading', async () => {
		await using env = await setUp()
		const { harness, alice, bob, carol } = env
		const asAlice = client(harness, alice.id)
		const asBob = client(harness, bob.id)

		const started = await asAlice.post(`${EXT}/start`, { userId: bob.handle })
		expect(started.status).toBe(200)
		const id: string = started.body.id
		expect((await asBob.post(`${EXT}/start`, { userId: alice.id })).body.id).toBe(id)
		expect((await asAlice.post(`${EXT}/start`, { userId: alice.id })).status).not.toBe(200)

		const sent = await asAlice.post(`${EXT}/send`, { conversationId: id, body: '  你好，Bob  ' })
		expect(sent.body).toMatchObject({
			conversationId: id,
			body: '你好，Bob',
			author: { id: alice.id },
		})
		await asAlice.post(`${EXT}/send`, { conversationId: id, body: '在吗？' })
		expect(
			(await asAlice.post(`${EXT}/send`, { conversationId: id, body: '   ' })).status,
		).not.toBe(200)

		const list = await asBob.get(`${EXT}/list`)
		expect(list.body.unread).toBe(2)
		expect(list.body.items).toHaveLength(1)
		expect(list.body.items[0]).toMatchObject({
			id,
			kind: 'direct',
			unread: 2,
			lastMessage: { body: '在吗？' },
		})
		expect(
			list.body.items[0].members.map((member: { id: string }) => member.id).toSorted(),
		).toEqual([alice.id, bob.id].toSorted())
		// The writer has nothing unread in their own conversation.
		expect((await asAlice.get(`${EXT}/list`)).body.unread).toBe(0)

		const detail = await asBob.get(`${EXT}/get?id=${id}`)
		expect(detail.body.messages.map((message: { body: string }) => message.body)).toEqual([
			'你好，Bob',
			'在吗？',
		])
		expect(detail.body.hasMore).toBe(false)
		const last = detail.body.messages[1].seq
		expect((await asBob.post(`${EXT}/read`, { conversationId: id, seq: last })).body).toEqual({
			unread: 0,
		})

		// Others cannot read it.
		expect((await client(harness, carol.id).get(`${EXT}/get?id=${id}`)).status).toBe(404)
		expect((await client(harness).get(`${EXT}/list`)).status).toBe(401)
	})

	it('sends one notice per unread streak, and none to someone reading', async () => {
		await using env = await setUp()
		const { harness, delivered, alice, bob } = env
		const asAlice = client(harness, alice.id)
		const asBob = client(harness, bob.id)
		const id: string = (await asAlice.post(`${EXT}/start`, { userId: bob.id })).body.id

		await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'one' })
		await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'two' })
		expect(
			delivered.map((notice) => [notice.recipientId, notice.kind, notice.titleKey, notice.path]),
		).toEqual([[bob.id, 'message.received', 'notice.message', `/messages/${id}`]])
		const seq = (await asBob.get(`${EXT}/list`)).body.items[0].lastMessage.seq
		await asBob.post(`${EXT}/read`, { conversationId: id, seq })
		await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'three' })
		expect(delivered).toHaveLength(2)
		expect(delivered[1]?.id).not.toBe(delivered[0]?.id)

		// Bob has the conversation open (his poll says so): reading as it comes, no notice.
		const seen = (await asBob.get(`${EXT}/list`)).body.items[0].lastMessage.seq
		await asBob.post(`${EXT}/read`, { conversationId: id, seq: seen })
		await asBob.get(`${EXT}/poll?since=${seen}&conversation=${id}`)
		await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'four' })
		expect(delivered).toHaveLength(2)
	})

	it('wakes a waiting poll with the new message', async () => {
		await using env = await setUp()
		const { harness, alice, bob } = env
		const asAlice = client(harness, alice.id)
		const asBob = client(harness, bob.id)
		const id: string = (await asAlice.post(`${EXT}/start`, { userId: bob.id })).body.id
		const first = await asBob.get(`${EXT}/poll?since=0&conversation=${id}`)
		expect(first.body).toMatchObject({ changed: false, messages: [], unread: 0 })

		const startedAt = Date.now()
		const waiting = asBob.get(`${EXT}/poll?since=${first.body.seq}&conversation=${id}&wait=10`)
		await new Promise((resolve) => setTimeout(resolve, 200))
		await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'ping' })
		const woken = await waiting
		expect(Date.now() - startedAt).toBeLessThan(5000)
		expect(woken.body).toMatchObject({ changed: true, unread: 1 })
		expect(woken.body.messages.map((message: { body: string }) => message.body)).toEqual(['ping'])
	})

	it('respects who may write to a member, except moderators', async () => {
		await using env = await setUp()
		const { harness, alice, bob, admin } = env
		const asAlice = client(harness, alice.id)
		const asBob = client(harness, bob.id)
		const id: string = (await asAlice.post(`${EXT}/start`, { userId: bob.id })).body.id

		expect((await asBob.get(`${EXT}/settings`)).body).toEqual({ allow: 'everyone' })
		await asBob.post(`${EXT}/preference`, { allow: 'nobody' })
		const refused = await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'hi' })
		expect(refused.status).toBe(403)
		expect(refused.body.error.key).toBe('messages.closed')
		expect((await client(harness, admin.id).post(`${EXT}/start`, { userId: bob.id })).status).toBe(
			200,
		)

		// 「People I follow」 without a follow plugin cannot be met, so it lets everyone through.
		await asBob.post(`${EXT}/preference`, { allow: 'following' })
		expect((await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'hi' })).status).toBe(200)
	})

	it('runs groups: owner, members, leaving and the size limit', async () => {
		await using env = await setUp()
		const { harness, core, alice, bob, carol } = env
		const asAlice = client(harness, alice.id)
		const asBob = client(harness, bob.id)
		const asCarol = client(harness, carol.id)

		const made = await asAlice.post(`${EXT}/group`, {
			title: ' 周末爬山 ',
			memberIds: [bob.id, carol.handle],
		})
		expect(made.status).toBe(200)
		const id: string = made.body.id
		await asBob.post(`${EXT}/send`, { conversationId: id, body: '我来！' })
		expect((await asCarol.get(`${EXT}/list`)).body.items[0]).toMatchObject({
			kind: 'group',
			title: '周末爬山',
			ownerId: alice.id,
			unread: 1,
		})
		// Only the owner renames or changes members.
		expect((await asBob.post(`${EXT}/rename`, { conversationId: id, title: 'x' })).status).toBe(403)
		expect(
			(await asAlice.post(`${EXT}/rename`, { conversationId: id, title: '周日爬山' })).body.title,
		).toBe('周日爬山')
		const removed = await asAlice.post(`${EXT}/members`, {
			conversationId: id,
			remove: [carol.id],
		})
		expect(removed.body.members).toHaveLength(2)
		expect((await asCarol.get(`${EXT}/get?id=${id}`)).status).toBe(404)

		// The owner leaving hands the group on.
		expect((await asAlice.post(`${EXT}/leave`, { conversationId: id })).body).toEqual({
			left: true,
		})
		expect((await asBob.get(`${EXT}/get?id=${id}`)).body.conversation.ownerId).toBe(bob.id)
		await asBob.post(`${EXT}/leave`, { conversationId: id })
		expect((await asBob.get(`${EXT}/list`)).body.items).toEqual([])

		const crowd = await Promise.all(
			Array.from({ length: GROUP_MEMBERS_MAX }, async (_, index) =>
				(await core.ensureUser({ subject: `test:m${index}`, displayName: `M${index}` })).unwrap(),
			),
		)
		const tooMany = await asAlice.post(`${EXT}/group`, {
			title: '',
			memberIds: crowd.map((user) => user.id),
		})
		expect(tooMany.body.error.key).toBe('messages.members_max')
	})

	it("hands a removed account's messages to Ghost", async () => {
		await using env = await setUp()
		const { harness, core, alice, bob } = env
		const asAlice = client(harness, alice.id)
		const id: string = (await asAlice.post(`${EXT}/start`, { userId: bob.id })).body.id
		await client(harness, bob.id).post(`${EXT}/send`, { conversationId: id, body: 'bye' })
		;(await core.removeUser(bob.id)).unwrap()
		const detail = await asAlice.get(`${EXT}/get?id=${id}`)
		expect(detail.body.messages[0]).toMatchObject({
			body: 'bye',
			author: { id: await core.findGhostId() },
		})
		expect(detail.body.conversation.members.map((member: { id: string }) => member.id)).toEqual([
			alice.id,
		])
	})

	it('denies starting and sending direct messages when messages.send is revoked', async () => {
		await using env = await setUp()
		const { harness, core, admin, alice, bob } = env
		const adminPrincipal = await core.principalOf(admin.id)
		const asAlice = client(harness, alice.id)
		const id: string = (await asAlice.post(`${EXT}/start`, { userId: bob.id })).body.id
		;(
			await core.setRoleGrant(adminPrincipal, 'member', {
				node: 'messages.send',
				categoryId: null,
				value: false,
			})
		).unwrap()
		expect(
			(await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'blocked' })).status,
		).toBe(403)
		expect((await asAlice.post(`${EXT}/start`, { userId: bob.id })).status).toBe(403)
	})

	it('lets a member block another, in direct messages and when adding to groups', async () => {
		await using env = await setUp()
		const { harness, delivered, admin, alice, bob, carol } = env
		const asAlice = client(harness, alice.id)
		const asBob = client(harness, bob.id)
		const id: string = (await asAlice.post(`${EXT}/start`, { userId: bob.id })).body.id
		const send = (from: typeof asAlice) =>
			from.post(`${EXT}/send`, { conversationId: id, body: 'hi' })

		expect((await asBob.post(`${EXT}/block`, { userId: alice.id, on: true })).body).toEqual({
			blocked: true,
		})
		expect((await asBob.get(`${EXT}/block-state?userId=${alice.id}`)).body).toEqual({
			blocked: true,
		})
		// The blocked side reads it as a closed inbox; the blocker is told to unblock first.
		expect((await send(asAlice)).body.error.key).toBe('messages.closed')
		expect((await send(asBob)).body.error.key).toBe('messages.blocked')
		expect(delivered).toHaveLength(0)
		const group = await asAlice.post(`${EXT}/group`, { title: '', memberIds: [bob.id, carol.id] })
		expect(group.status).toBe(403)

		// Blocking does not keep moderators out.
		await asBob.post(`${EXT}/block`, { userId: admin.id, on: true })
		const asAdmin = client(harness, admin.id)
		const official = (await asAdmin.post(`${EXT}/start`, { userId: bob.id })).body.id
		expect(
			(await asAdmin.post(`${EXT}/send`, { conversationId: official, body: 'hello' })).status,
		).toBe(200)

		await asBob.post(`${EXT}/block`, { userId: alice.id, on: false })
		expect((await send(asAlice)).status).toBe(200)
	})

	it('sends no notice to someone about a group message by a person they blocked', async () => {
		await using env = await setUp()
		const { harness, delivered, alice, bob, carol } = env
		const asAlice = client(harness, alice.id)
		const id: string = (
			await asAlice.post(`${EXT}/group`, { title: 'G', memberIds: [bob.id, carol.id] })
		).body.id
		await client(harness, bob.id).post(`${EXT}/block`, { userId: alice.id, on: true })
		await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'hi all' })
		await vi.waitFor(() => expect(delivered.map((n) => n.recipientId)).toEqual([carol.id]))
	})

	it('stops showing a group to someone removed while their poll waits', async () => {
		await using env = await setUp()
		const { harness, alice, bob, carol } = env
		const asAlice = client(harness, alice.id)
		const id: string = (
			await asAlice.post(`${EXT}/group`, { title: 'G', memberIds: [bob.id, carol.id] })
		).body.id
		const waiting = client(harness, bob.id).get(`${EXT}/poll?since=0&conversation=${id}&wait=2`)
		await new Promise((resolve) => setTimeout(resolve, 300))
		await asAlice.post(`${EXT}/members`, { conversationId: id, remove: [bob.id] })
		await asAlice.post(`${EXT}/send`, { conversationId: id, body: 'after bob left' })
		expect((await waiting).body.messages).toEqual([])
	})

	it('exposes only the single reported message to current conversation members via lookupReportableMessage', async () => {
		await using env = await setUp()
		const { harness, core, admin, alice, bob, carol } = env
		const asAlice = client(harness, alice.id)
		const id: string = (
			await asAlice.post(`${EXT}/group`, { title: '私密群', memberIds: [bob.id] })
		).body.id
		const first = (await asAlice.post(`${EXT}/send`, { conversationId: id, body: '普通消息' })).body
		const second = (await asAlice.post(`${EXT}/send`, { conversationId: id, body: '违规私信' }))
			.body

		const bobPrincipal = await core.principalOf(bob.id)
		const carolPrincipal = await core.principalOf(carol.id)
		const adminPrincipal = await core.principalOf(admin.id)

		// Current member sees only that single message without conversationId or other messages.
		const found = await core.lookupReportableMessage(bobPrincipal, second.id)
		expect(found).toEqual({ id: second.id, authorId: alice.id, body: '违规私信' })
		expect(found).not.toHaveProperty('conversationId')

		// Non-member and even an admin outside the conversation get null.
		expect(await core.lookupReportableMessage(carolPrincipal, second.id)).toBeNull()
		expect(await core.lookupReportableMessage(adminPrincipal, second.id)).toBeNull()
		expect(await core.lookupReportableMessage(adminPrincipal, first.id)).toBeNull()

		// Once removed from the group, former member can no longer look up the message.
		await asAlice.post(`${EXT}/members`, { conversationId: id, remove: [bob.id] })
		expect(await core.lookupReportableMessage(bobPrincipal, second.id)).toBeNull()
	})
})

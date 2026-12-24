import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import type { ForumNotification, NotificationPageDto } from '@pluxum/domain'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it, vi } from 'vitest'
import {
	ForumNotificationsPlugin,
	INBOX_CHANNEL_ID,
	NOTIFICATIONS_EXT_ID,
	NOTIFICATIONS_MIGRATIONS_DIR,
} from '../src/index.ts'

const MISSING_ID = '00000000-0000-4000-8000-000000000000'

const FakeAuth = createFakeAuthPlugin()

const bridgedNotifications: ForumNotification[] = []

class BridgePlugin extends definePlugin({ id: 'test-bridge', inject: ['forum'] }) {
	override setup(): void {
		this.forum.registerNotificationChannel({
			id: 'test-mail.bridge',
			deliver: (notification) => {
				bridgedNotifications.push(notification)
			},
		})
	}
}

async function setUp(withBridge = false) {
	bridgedNotifications.length = 0
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumNotificationsPlugin, { migrations: NOTIFICATIONS_MIGRATIONS_DIR })
	if (withBridge) harness.register(BridgePlugin)
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
	const adminUser = (
		await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
	).unwrap()
	;(await core.grantRole(adminUser.id, 'admin')).unwrap()
	const admin = await core.principalOf(adminUser.id)
	const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
	const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
	const category = (await core.createCategory(admin, { name: 'General' })).unwrap()
	const thread = (
		await core.createThread(await core.principalOf(alice.id), {
			categoryId: category.id,
			title: 'Notifications Thread',
			body: 'Opening body',
		})
	).unwrap()
	return {
		harness,
		core,
		admin,
		alice,
		bob,
		category,
		thread,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

const LIST = `/ext/${NOTIFICATIONS_EXT_ID}/list`
const UNREAD_COUNT = `/ext/${NOTIFICATIONS_EXT_ID}/unread-count`
const MARK_READ = `/ext/${NOTIFICATIONS_EXT_ID}/mark-read`
const MARK_ALL_READ = `/ext/${NOTIFICATIONS_EXT_ID}/mark-all-read`
const MARK_READ_PATH = `/ext/${NOTIFICATIONS_EXT_ID}/mark-read-path`

const noticeAt = (id: string, recipientId: string, path: string): ForumNotification => ({
	id: `00000000-0000-4000-8000-0000000003${id}`,
	recipientId,
	kind: 'message.received',
	title: 'sent you a message',
	path,
	createdAt: new Date().toISOString(),
})

describe('ForumNotificationsPlugin', () => {
	it('delivers reply notifications to thread authors, skips self-replies, and fans out to bridge channels', async () => {
		await using env = await setUp(true)
		const { harness, core, alice, bob, thread } = env

		// Alice replying to her own thread must NOT notify her.
		;(
			await core.createPost(await core.principalOf(alice.id), {
				threadId: thread.id,
				body: 'Self follow-up note',
			})
		).unwrap()
		expect((await client(harness, alice.id).get(UNREAD_COUNT)).body).toEqual({ count: 0 })
		expect(bridgedNotifications).toEqual([])

		// Bob replying to Alice's thread notifies Alice across both inbox and bridge channels.
		const reply = (
			await core.createPost(await core.principalOf(bob.id), {
				threadId: thread.id,
				body: 'Here is a helpful reply!',
			})
		).unwrap()

		expect((await client(harness, alice.id).get(UNREAD_COUNT)).body).toEqual({ count: 1 })
		expect((await client(harness, bob.id).get(UNREAD_COUNT)).body).toEqual({ count: 0 })

		const listResponse = await client(harness, alice.id).get(LIST)
		expect(listResponse.status).toBe(200)
		const page: NotificationPageDto = listResponse.body
		expect(page.total).toBe(1)
		expect(page.unreadCount).toBe(1)
		expect(page.items[0]).toMatchObject({
			id: reply.id,
			recipientId: alice.id,
			kind: 'thread.reply',
			title: 'Bob 回复了你的主题《Notifications Thread》',
			body: 'Here is a helpful reply!',
			path: `/t/${thread.ref}/${reply.number}`,
			threadId: thread.id,
			postId: reply.id,
			actor: { id: bob.id, handle: bob.handle, displayName: 'Bob' },
			read: false,
			readAt: null,
		})

		expect(bridgedNotifications).toHaveLength(1)
		expect(bridgedNotifications[0]).toMatchObject({
			id: reply.id,
			recipientId: alice.id,
			kind: 'thread.reply',
			path: `/t/${thread.ref}/${reply.number}`,
			actor: { id: bob.id, handle: bob.handle, displayName: 'Bob' },
		})

		// Alice answering inside Bob's floor tells Bob, not herself as the thread's author.
		const inner = (
			await core.createPost(await core.principalOf(alice.id), {
				threadId: thread.id,
				body: 'Thanks!',
				parentId: reply.id,
			})
		).unwrap()
		const bobPage: NotificationPageDto = (await client(harness, bob.id).get(LIST)).body
		expect(bobPage.items[0]).toMatchObject({
			id: inner.id,
			recipientId: bob.id,
			kind: 'post.reply',
			title: 'Alice 在《Notifications Thread》中回复了你',
			path: `/t/${thread.ref}/${inner.number}`,
		})
		expect((await client(harness, alice.id).get(UNREAD_COUNT)).body).toEqual({ count: 1 })
	})

	it('summarizes a reply written in Markdown as plain text', async () => {
		await using env = await setUp()
		const { harness, core, alice, bob, thread } = env
		;(
			await core.createPost(await core.principalOf(bob.id), {
				threadId: thread.id,
				body: '[@Alice Admin](/u/alice) **thanks**, see [the guide](https://example.com/guide) and `code`',
			})
		).unwrap()
		const page: NotificationPageDto = (await client(harness, alice.id).get(LIST)).body
		expect(page.items[0]?.body).toBe('@Alice Admin thanks , see the guide and code')
	})

	it('settles a member’s unread notifications that lead to a path, and only theirs', async () => {
		await using env = await setUp()
		const { harness, core, alice, bob } = env
		await core.deliverNotification(noticeAt('01', alice.id, '/messages/c1'))
		await core.deliverNotification(noticeAt('02', alice.id, '/messages/c2'))
		await core.deliverNotification(noticeAt('03', bob.id, '/messages/c1'))
		const asAlice = client(harness, alice.id)

		expect((await client(harness).post(MARK_READ_PATH, { path: '/messages/c1' })).status).toBe(401)
		expect(await asAlice.post(MARK_READ_PATH, { path: '/messages/c1' })).toEqual({
			status: 200,
			body: { marked: 1, unreadCount: 1 },
		})
		// Nothing left to settle there, and the other conversation and Bob's notice stay unread.
		expect((await asAlice.post(MARK_READ_PATH, { path: '/messages/c1' })).body).toEqual({
			marked: 0,
			unreadCount: 1,
		})
		expect((await client(harness, bob.id).get(UNREAD_COUNT)).body).toEqual({ count: 1 })
	})

	it('persists direct core.deliverNotification calls idempotently and supports pagination & unread filtering', async () => {
		await using env = await setUp()
		const { harness, core, alice, bob } = env

		const custom: ForumNotification = {
			id: '00000000-0000-4000-8000-000000000101',
			recipientId: alice.id,
			kind: 'system.welcome',
			title: '欢迎来到 Pluxum 论坛',
			body: '祝你交流愉快',
			path: '/',
			actor: { id: bob.id, handle: bob.handle, displayName: 'Bob' },
			createdAt: '2026-11-15T10:00:00.000Z',
		}
		const second: ForumNotification = {
			id: '00000000-0000-4000-8000-000000000102',
			recipientId: alice.id,
			kind: 'system.notice',
			title: '第二条系统通知',
			createdAt: '2026-11-15T10:05:00.000Z',
		}
		const third: ForumNotification = {
			id: '00000000-0000-4000-8000-000000000103',
			recipientId: alice.id,
			kind: 'system.notice',
			title: '第三条系统通知',
			createdAt: '2026-11-15T10:10:00.000Z',
		}

		expect(await core.deliverNotification(custom)).toEqual([INBOX_CHANNEL_ID])
		// Delivering the exact same notification ID again is a no-op.
		expect(await core.deliverNotification(custom)).toEqual([INBOX_CHANNEL_ID])
		await core.deliverNotification(second)
		await core.deliverNotification(third)

		const asAlice = client(harness, alice.id)
		const firstPage: NotificationPageDto = (await asAlice.get(`${LIST}?page=1&pageSize=2`)).body
		expect(firstPage).toMatchObject({
			page: 1,
			pageSize: 2,
			total: 3,
			unreadCount: 3,
		})
		expect(firstPage.items.map((item) => item.id)).toEqual([third.id, second.id])

		const secondPage: NotificationPageDto = (await asAlice.get(`${LIST}?page=2&pageSize=2`)).body
		expect(secondPage).toMatchObject({
			page: 2,
			pageSize: 2,
			total: 3,
			unreadCount: 3,
		})
		expect(secondPage.items.map((item) => item.id)).toEqual([custom.id])
		expect(secondPage.items[0]?.actor).toEqual({
			id: bob.id,
			handle: bob.handle,
			displayName: 'Bob',
		})

		// Mark `second` read and check `unreadOnly=true` filtering.
		expect((await asAlice.post(MARK_READ, { id: second.id })).status).toBe(200)
		const unreadOnlyPage: NotificationPageDto = (await asAlice.get(`${LIST}?unreadOnly=true`)).body
		expect(unreadOnlyPage.total).toBe(2)
		expect(unreadOnlyPage.unreadCount).toBe(2)
		expect(unreadOnlyPage.items.map((item) => item.id)).toEqual([third.id, custom.id])
	})

	it('enforces authentication and recipient ownership on mark-read and mark-all-read', async () => {
		await using env = await setUp()
		const { harness, core, alice, bob, thread } = env

		const bobReply = (
			await core.createPost(await core.principalOf(bob.id), {
				threadId: thread.id,
				body: 'Reply for Alice',
			})
		).unwrap()
		const bobNotification: ForumNotification = {
			id: '00000000-0000-4000-8000-000000000201',
			recipientId: bob.id,
			kind: 'system.info',
			title: 'Notification for Bob',
			createdAt: new Date().toISOString(),
		}
		await core.deliverNotification(bobNotification)

		// Guests are rejected on all 4 endpoints.
		const guest = client(harness)
		expect((await guest.get(LIST)).status).toBe(401)
		expect((await guest.get(UNREAD_COUNT)).status).toBe(401)
		expect((await guest.post(MARK_READ, { id: bobReply.id })).status).toBe(401)
		expect((await guest.post(MARK_ALL_READ, {})).status).toBe(401)

		const asAlice = client(harness, alice.id)
		const asBob = client(harness, bob.id)

		// Bob cannot mark Alice's notification read; returns 404 and leaves Alice's unread.
		expect((await asBob.post(MARK_READ, { id: bobReply.id })).status).toBe(404)
		expect((await asAlice.get(UNREAD_COUNT)).body).toEqual({ count: 1 })
		expect((await asAlice.post(MARK_READ, { id: MISSING_ID })).status).toBe(404)
		expect((await asAlice.post(MARK_READ, { id: 'not-a-uuid' })).status).toBe(404)

		// Alice marks her own notification read; repeating the call is idempotent.
		const firstMark = await asAlice.post(MARK_READ, { id: bobReply.id })
		expect(firstMark).toEqual({
			status: 200,
			body: {
				id: bobReply.id,
				read: true,
				readAt: expect.any(String),
				unreadCount: 0,
			},
		})
		const secondMark = await asAlice.post(MARK_READ, { id: bobReply.id })
		expect(secondMark.status).toBe(200)
		expect(secondMark.body.readAt).toBe(firstMark.body.readAt)

		// Deliver two more unread notifications to Alice; mark-all-read clears Alice's without touching Bob's.
		await core.deliverNotification({
			id: '00000000-0000-4000-8000-000000000202',
			recipientId: alice.id,
			kind: 'system.a',
			title: 'Alice 1',
			createdAt: new Date().toISOString(),
		})
		await core.deliverNotification({
			id: '00000000-0000-4000-8000-000000000203',
			recipientId: alice.id,
			kind: 'system.b',
			title: 'Alice 2',
			createdAt: new Date().toISOString(),
		})
		expect((await asAlice.get(UNREAD_COUNT)).body).toEqual({ count: 2 })
		expect((await asBob.get(UNREAD_COUNT)).body).toEqual({ count: 1 })

		expect(await asAlice.post(MARK_ALL_READ, {})).toEqual({
			status: 200,
			body: { marked: 2, unreadCount: 0 },
		})
		expect((await asAlice.get(UNREAD_COUNT)).body).toEqual({ count: 0 })
		expect((await asBob.get(UNREAD_COUNT)).body).toEqual({ count: 1 })
	})

	it('forgets the names of people who left or went anonymous', async () => {
		await using env = await setUp()
		const { harness, core, admin, alice, bob, thread } = env
		const carol = (await core.ensureUser({ subject: 'test:carol', displayName: 'Carol' })).unwrap()
		const reply = async (userId: string, threadId: string) =>
			(await core.createPost(await core.principalOf(userId), { threadId, body: 'reply' })).unwrap()
		const inbox = async () => {
			const page: NotificationPageDto = (await client(harness, alice.id).get(LIST)).body
			return page
		}
		await reply(bob.id, thread.id)
		const second = (
			await core.createThread(await core.principalOf(alice.id), {
				categoryId: env.category.id,
				title: 'Second',
				body: 'body',
			})
		).unwrap()
		await reply(carol.id, second.id)
		await vi.waitFor(async () => expect((await inbox()).items).toHaveLength(2))
		expect(JSON.stringify(await inbox())).toContain('Bob')

		;(await core.removeUser(bob.id)).unwrap()
		expect(JSON.stringify(await inbox())).not.toMatch(new RegExp(`Bob|${bob.id}`))

		const masked = (await core.createCategory(admin, { name: 'Masked' })).unwrap()
		core.registerAnonymityPolicy({
			allowsOptIn: () => true,
			category: (slug) => slug === masked.slug,
		})
		expect(JSON.stringify(await inbox())).toContain('Carol')
		;(await core.updateThread(admin, second.id, { categoryId: masked.id })).unwrap()
		await vi.waitFor(async () =>
			expect(JSON.stringify(await inbox())).not.toMatch(new RegExp(`Carol|${carol.id}`)),
		)
	})
})

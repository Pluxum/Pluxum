import { ForumApiPlugin } from '@pluxum/api'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import { ForumTagsPlugin, TAGS_EXT_ID, TAGS_MIGRATIONS_DIR } from '../src'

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

const EXT = `/ext/${TAGS_EXT_ID}`

async function setUp() {
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumTagsPlugin, { migrations: TAGS_MIGRATIONS_DIR })
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')

	const adminUser = (
		await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
	).unwrap()
	;(await core.grantRole(adminUser.id, 'admin')).unwrap()
	const admin = await core.principalOf(adminUser.id)
	const aliceUser = (
		await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })
	).unwrap()
	const alice = await core.principalOf(aliceUser.id)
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
	return {
		harness,
		core,
		admin,
		adminUser,
		alice,
		talk,
		staff,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

const titles = (body: { items: Array<{ title: string }> }) => body.items.map((item) => item.title)

describe('ForumTagsPlugin', () => {
	it('files threads under the topics their opening post names, as each reader may see them', async () => {
		await using ctx = await setUp()
		const { harness, core, admin, adminUser, alice, talk, staff } = ctx
		const guest = client(harness)
		const first = (
			await core.createThread(alice, {
				categoryId: talk.id,
				title: 'First',
				body: '今天#天气#不错 [#Rust#](/tags/Rust)',
			})
		).unwrap()
		const second = (
			await core.createThread(alice, {
				categoryId: talk.id,
				title: 'Second',
				body: '#天气# 又来了',
			})
		).unwrap()
		;(
			await core.createThread(admin, {
				categoryId: staff.id,
				title: 'Secret',
				body: '#天气# #内部#',
			})
		).unwrap()
		// A reply names a topic: it does not file its thread, but makes the thread active.
		;(await core.createPost(alice, { threadId: first.id, body: '#闲聊#' })).unwrap()

		const active = await guest.get(`${EXT}/threads?name=${encodeURIComponent('天气')}`)
		expect(active.status).toBe(200)
		expect(active.body.tag).toEqual({ name: '天气', threads: 2 })
		expect(titles(active.body)).toEqual(['First', 'Second'])
		expect(active.body.items[0].category.slug).toBe('talk')
		const newest = await guest.get(`${EXT}/threads?name=${encodeURIComponent('天气')}&order=new`)
		expect(titles(newest.body)).toEqual(['Second', 'First'])
		const asAdmin = await client(harness, adminUser.id).get(
			`${EXT}/threads?name=${encodeURIComponent('天气')}`,
		)
		expect(asAdmin.body.tag.threads).toBe(3)
		expect((await guest.get(`${EXT}/threads?name=rust`)).body.tag.name).toBe('Rust')
		expect((await guest.get(`${EXT}/threads?name=${encodeURIComponent('闲聊')}`)).status).toBe(404)

		expect((await guest.get(`${EXT}/hot`)).body.items).toEqual([
			{ name: '天气', threads: 2 },
			{ name: 'Rust', threads: 1 },
		])
		expect((await guest.get(`${EXT}/suggest?q=${encodeURIComponent('内')}`)).body.items).toEqual([])
		expect(
			(await client(harness, adminUser.id).get(`${EXT}/suggest?q=${encodeURIComponent('内')}`)).body
				.items,
		).toEqual([{ name: '内部', threads: 1 }])

		// Editing the opening post refiles; moving follows the thread; deleting drops it.
		const opening = (await core.getThread(alice, second.id)).unwrap().posts.items[0]?.id ?? ''
		;(await core.updatePost(alice, opening, { body: '改成 #Rust#' })).unwrap()
		expect((await guest.get(`${EXT}/threads?name=rust`)).body.tag.threads).toBe(2)
		expect(
			(await guest.get(`${EXT}/threads?name=${encodeURIComponent('天气')}`)).body.tag.threads,
		).toBe(1)
		;(await core.updateThread(admin, second.ref, { categoryId: staff.id })).unwrap()
		expect((await guest.get(`${EXT}/threads?name=rust`)).body.tag.threads).toBe(1)
		;(await core.deleteThread(alice, first.ref)).unwrap()
		expect((await guest.get(`${EXT}/threads?name=rust`)).body.tag.threads).toBe(0)
	})
})

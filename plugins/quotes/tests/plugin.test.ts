import type { Authentication, ForumAuth } from '@pluxum/auth'
import { ForumApiPlugin } from '@pluxum/api'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import type { ForumNotification, ThreadDetailDto } from '@pluxum/domain'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import {
	ForumQuotesPlugin,
	QUOTES_EXT_ID,
	QUOTES_MIGRATIONS_DIR,
	quotedTargets,
	quoteNoticeId,
} from '../src/index.ts'

/** Stand-in identity provider: the `x-test-user` header names the account a request acts as. */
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
			publicOrigin: () => 'https://forum.example',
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

const QUOTED_BY = `/ext/${QUOTES_EXT_ID}/quoted-by`

/** Alice opens a topic and Carol replies in it; Bob is around to quote them. */
async function setUp() {
	const delivered: ForumNotification[] = []
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumQuotesPlugin, { migrations: QUOTES_MIGRATIONS_DIR })
	await harness.runtime.startAll()

	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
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
	const category = (await core.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
	const as = (userId: string) => core.principalOf(userId)
	const topic = (
		await core.createThread(await as(alice.id), {
			categoryId: category.id,
			title: 'Original',
			body: 'the original words',
		})
	).unwrap()
	const carolReply = (
		await core.createPost(await as(carol.id), { threadId: topic.id, body: 'a fine reply' })
	).unwrap()
	const other = (
		await core.createThread(await as(bob.id), {
			categoryId: category.id,
			title: 'Elsewhere',
			body: 'nothing yet',
		})
	).unwrap()
	/** The quote count on the topic and the sidebar list, as `userId` sees them. */
	const quoted = async (userId?: string) => {
		const page = await client(harness, userId).get(`/threads/${topic.id}`)
		expect(page.status).toBe(200)
		const detail: ThreadDetailDto = page.body
		const list = await client(harness, userId).get(`${QUOTED_BY}?threadId=${topic.id}`)
		expect(list.status).toBe(200)
		const items: unknown[] = list.body.items
		return { ext: detail.thread.ext[QUOTES_EXT_ID], items }
	}
	const opening =
		(await core.getThread(await as(alice.id), topic.id)).unwrap().posts.items[0]?.id ?? ''
	return {
		harness,
		core,
		delivered,
		as,
		alice,
		bob,
		carol,
		topic,
		opening,
		carolReply,
		other,
		quoted,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

describe('quotedTargets', () => {
	it('finds links to threads and floors of this site, once each', () => {
		const body = [
			'see [this](/t/12-hello) and [floor 3](/t/12/3)',
			'also https://forum.example/t/12#post-3 and <https://forum.example/c/talk/t/40>',
			'not https://elsewhere.example/t/99 nor /x/t/98 nor `/t/97` nor [x](/t/abc)',
			'```\n/t/96\n```',
			'bare /t/55/2。',
		].join('\n')
		expect(quotedTargets(body, 'forum.example')).toEqual([
			{ ref: '12-hello', floor: 1 },
			{ ref: '12', floor: 3 },
			{ ref: '40', floor: 1 },
			{ ref: '55', floor: 2 },
		])
		expect(quotedTargets('https://forum.example/t/12', null)).toEqual([])
	})
})

describe('ForumQuotesPlugin', () => {
	it('records a quote, counts it, lists it and notifies the quoted author once', async () => {
		await using env = await setUp()
		const { core, delivered, as, alice, bob, carol, topic, opening, carolReply, other, quoted } =
			env
		expect(await quoted()).toEqual({ ext: undefined, items: [] })

		const reply = (
			await core.createPost(await as(bob.id), {
				threadId: other.id,
				body: `Look: /t/${topic.ref}\n\nand [Carol](/t/${topic.ref}/2)`,
			})
		).unwrap()
		const seen = await quoted()
		expect(seen.ext).toEqual({ quotedBy: 1 })
		expect(seen.items).toEqual([
			expect.objectContaining({
				postId: reply.id,
				threadTitle: 'Elsewhere',
				floor: 2,
				author: expect.objectContaining({ id: bob.id, displayName: 'Bob' }),
			}),
		])
		expect(delivered.map(({ recipientId, kind, title }) => ({ recipientId, kind, title }))).toEqual(
			expect.arrayContaining([
				{ recipientId: alice.id, kind: 'post.quoted', title: 'Bob 转发了你的帖子' },
				{ recipientId: carol.id, kind: 'post.quoted', title: 'Bob 转发了你的帖子' },
			]),
		)
		expect(delivered.map((notice) => notice.id).toSorted()).toEqual(
			[quoteNoticeId(reply.id, carolReply.id), quoteNoticeId(reply.id, opening)].toSorted(),
		)
		expect(delivered[0]?.path).toBe(`/t/${other.ref}/2`)

		// Editing keeps the quote without a second notice; dropping the link removes it.
		delivered.length = 0
		;(await core.updatePost(await as(bob.id), reply.id, { body: `Still /t/${topic.ref}` })).unwrap()
		expect(delivered).toEqual([])
		expect((await quoted()).ext).toEqual({ quotedBy: 1 })
		;(await core.updatePost(await as(bob.id), reply.id, { body: 'never mind' })).unwrap()
		expect(await quoted()).toEqual({ ext: undefined, items: [] })
	})

	it('ignores links within the same thread and to posts that do not exist', async () => {
		await using env = await setUp()
		const { core, delivered, as, alice, topic, quoted } = env
		;(
			await core.createPost(await as(alice.id), {
				threadId: topic.id,
				body: `as said in /t/${topic.ref}/2 and /t/${topic.ref}/99 and /t/999999`,
			})
		).unwrap()
		expect(await quoted()).toEqual({ ext: undefined, items: [] })
		expect(delivered.filter((notice) => notice.kind === 'post.quoted')).toEqual([])
	})

	it('forgets quotes when the quoting post or the quoted thread is deleted', async () => {
		await using env = await setUp()
		const { harness, core, as, alice, bob, topic, other, quoted } = env
		const reply = (
			await core.createPost(await as(bob.id), { threadId: other.id, body: `/t/${topic.ref}` })
		).unwrap()
		;(await core.deletePost(await as(bob.id), reply.id)).unwrap()
		expect(await quoted()).toEqual({ ext: undefined, items: [] })

		;(
			await core.createPost(await as(bob.id), { threadId: other.id, body: `/t/${topic.ref}` })
		).unwrap()
		expect((await quoted()).ext).toEqual({ quotedBy: 1 })
		;(await core.deleteThread(await as(alice.id), topic.id)).unwrap()
		const remaining = await harness.db.execute(
			'SELECT count(*)::int AS count FROM plugin_quotes.quotes WHERE target_thread_id = $1',
			[topic.id],
		)
		expect(remaining.rows[0]?.count).toBe(0)
	})
})

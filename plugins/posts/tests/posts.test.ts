import type { Authentication, ForumAuth } from '@pluxum/auth'
import { ForumApiPlugin } from '@pluxum/api'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import type { ForumNotification, PostDto, ThreadDetailDto, ThreadDto } from '@pluxum/domain'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
	DRAFTS_EXT_ID,
	DRAFTS_PER_USER,
	ForumPostsPlugin,
	MENTION_LIMIT,
	mentionedRefs,
	MENTIONS_EXT_ID,
	POSTS_MIGRATIONS_DIR,
	REACTIONS_EXT_ID,
	ReadState,
	READS_EXT_ID,
	REVIVE_EXT_ID,
	SOLVED_EXT_ID,
} from '../src'

const DAY_MS = 86_400_000

/** A mention as the composer writes it. */
const at = (handle: string) => `[@x](/u/${handle})`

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

/** Core, api and posts on PGlite, with an admin, three members and a thread by Alice. */
async function start() {
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumPostsPlugin, {
		migrations: POSTS_MIGRATIONS_DIR,
		initialConfig: { reactions: { usefulCategories: ['help'] } },
	})
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')

	const member = async (name: string) =>
		(
			await core.ensureUser({
				subject: `test:${name}`,
				displayName: name,
				handleHint: name.toLowerCase(),
			})
		).unwrap()
	const root = await member('Root')
	;(await core.grantRole(root.id, 'admin')).unwrap()
	const admin = await core.principalOf(root.id)
	const [alice, bob, carol] = [await member('Alice'), await member('Bob'), await member('Carol')]
	const category = (await core.createCategory(admin, { name: 'Help', slug: 'help' })).unwrap()
	const thread = (
		await core.createThread(await core.principalOf(alice.id), {
			categoryId: category.id,
			title: 'How?',
			body: 'question',
		})
	).unwrap()
	const reply = async (userId: string, body: string) =>
		(await core.createPost(await core.principalOf(userId), { threadId: thread.id, body })).unwrap()
	const bobReply = await reply(bob.id, '**Use** the [docs](https://example.com).')

	const delivered: ForumNotification[] = []
	core.registerNotificationChannel({
		id: 'test.collect',
		deliver: (notification) => {
			delivered.push(notification)
		},
	})

	return {
		harness,
		core,
		admin,
		alice,
		bob,
		carol,
		category,
		thread,
		bobReply,
		reply,
		delivered,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

/** Calls the API as `userId`, or as a guest. */
function client(harness: TestRuntimeHarness, userId?: string) {
	const call = async (path: string, payload?: unknown, headers: Record<string, string> = {}) => {
		const response = await harness.request(`/api/forum${path}`, {
			method: payload === undefined ? 'GET' : 'POST',
			headers: {
				...(userId === undefined ? {} : { 'x-test-user': userId }),
				...(payload === undefined ? {} : { 'content-type': 'application/json' }),
				...headers,
			},
			body: payload === undefined ? undefined : JSON.stringify(payload),
		})
		const text = await response.text()
		// Parsed JSON stays untyped here; each test states the shape it expects.
		return { status: response.status, body: text ? JSON.parse(text) : undefined }
	}
	return {
		get: (path: string) => call(path),
		post: call,
	}
}

async function page(harness: TestRuntimeHarness, threadId: string, userId?: string) {
	const { body } = await client(harness, userId).get(`/threads/${threadId}`)
	const detail: ThreadDetailDto = body
	return {
		thread: detail.thread,
		post: (id: string): PostDto | undefined => detail.posts.items.find((post) => post.id === id),
	}
}

const REACT = `/ext/${REACTIONS_EXT_ID}/react`
const ACCEPT = `/ext/${SOLVED_EXT_ID}/accept`
const DRAFTS = `/ext/${DRAFTS_EXT_ID}`

afterEach(() => {
	vi.useRealTimers()
})

describe('ForumPostsPlugin', () => {
	it('sets reactions idempotently and counts each one into the thread heat once', async () => {
		// The forum service is a frozen set of bound methods, so spy before it is built.
		const heat = vi.spyOn(ForumCorePlugin.prototype, 'adjustEngagement')
		onTestFinished(() => heat.mockRestore())
		await using env = await start()
		const { harness, alice, carol, thread, bobReply } = env
		const asAlice = client(harness, alice.id)
		const useful = { postId: bobReply.id, kind: 'useful', on: true }

		await asAlice.post(REACT, useful)
		await asAlice.post(REACT, useful)
		await client(harness, carol.id).post(REACT, { postId: bobReply.id, on: true })
		expect((await page(harness, thread.id, alice.id)).post(bobReply.id)?.ext).toMatchObject({
			[REACTIONS_EXT_ID]: { count: 1, reacted: false, useful: { count: 1, reacted: true } },
		})
		await asAlice.post(REACT, { ...useful, on: false })
		await asAlice.post(REACT, { ...useful, on: false })
		// 「有用」 weighs 3 and a like 1; repeats add nothing.
		expect(heat.mock.calls.map(([, points]) => points)).toEqual([3, 1, -3])

		const posts = env.harness.runtime.getService('posts')
		expect(await posts?.receivedCounts(env.bob.id)).toEqual({ likes: 1, useful: 0 })
	})

	it('refuses guests, cross-site writes, hidden posts and callers without the right', async () => {
		await using env = await start()
		const { harness, core, admin, alice, carol, thread, bobReply } = env
		const react = { postId: bobReply.id, on: true }
		const accept = { postId: bobReply.id, on: true }

		expect((await client(harness).post(REACT, react)).status).toBe(401)
		expect((await client(harness).post(ACCEPT, accept)).status).toBe(401)
		const crossSite = await client(harness, alice.id).post(REACT, react, { origin: 'https://evil' })
		expect(crossSite.status).toBe(403)
		// Only the asker and moderators accept answers.
		expect((await client(harness, carol.id).post(ACCEPT, accept)).status).toBe(403)

		// 「有用」 only exists in the categories that list it.
		const other = (await core.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
		const talk = (
			await core.createThread(admin, { categoryId: other.id, title: 'Talk', body: 'x' })
		).unwrap()
		const talkPost = (await core.createPost(admin, { threadId: talk.id, body: 'y' })).unwrap()
		expect(
			(
				await client(harness, alice.id).post(REACT, {
					postId: talkPost.id,
					kind: 'useful',
					on: true,
				})
			).status,
		).toBe(403)

		const dispose = core.registerPermissionPolicy({
			id: 'test.hidden',
			evaluate: ({ principal, action }) =>
				principal.userId === carol.id && action === 'thread.view' ? 'deny' : 'abstain',
		})
		const asCarol = client(harness, carol.id)
		expect((await asCarol.post(REACT, react)).status).toBe(404)
		expect((await asCarol.post(`/ext/${READS_EXT_ID}/mark`, { threadId: thread.id })).status).toBe(
			404,
		)
		dispose()
	})

	it('keeps one accepted answer in step with edits and deletion, and names no anonymous author', async () => {
		await using env = await start()
		const { harness, core, alice, bob, thread, bobReply, reply, delivered } = env
		const asAlice = client(harness, alice.id)
		const carolReply = await reply(env.carol.id, 'Try again.')
		const solution = async () => (await page(harness, thread.id)).thread.ext[SOLVED_EXT_ID]

		await asAlice.post(ACCEPT, { postId: bobReply.id, on: true })
		await asAlice.post(ACCEPT, { postId: bobReply.id, on: true })
		expect(delivered.filter((item) => item.kind === 'post.accepted')).toHaveLength(1)
		expect(await solution()).toMatchObject({ floor: 2, excerpt: 'Use the docs.' })

		await asAlice.post(ACCEPT, { postId: carolReply.id, on: true })
		// Withdrawing a post that is not the answer leaves the answer alone.
		expect((await asAlice.post(ACCEPT, { postId: bobReply.id, on: false })).body).toEqual({
			threadId: thread.id,
			postId: carolReply.id,
		})

		await asAlice.post(ACCEPT, { postId: bobReply.id, on: true })
		const asBob = await core.principalOf(bob.id)
		;(await core.updatePost(asBob, bobReply.id, { body: 'Read the *manual*.' })).unwrap()
		expect(await solution()).toMatchObject({ excerpt: 'Read the manual.' })

		// The core refuses to serve anonymous threads unless someone (the modes plugin) masks them.
		core.registerAnonymityPolicy({ allowsOptIn: () => true, category: () => false })
		await core.protectThreads([thread.id])
		expect(await solution()).toMatchObject({ author: null })

		;(await core.deletePost(asBob, bobReply.id)).unwrap()
		expect(await solution()).toBeUndefined()
	})

	it('hands reactions to Ghost on account removal without doubling them', async () => {
		await using env = await start()
		const { harness, core, alice, carol, bobReply } = env
		await Promise.all(
			[alice, carol].map((user) =>
				client(harness, user.id).post(REACT, { postId: bobReply.id, on: true }),
			),
		)
		;(await core.removeUser(alice.id)).unwrap()
		;(await core.removeUser(carol.id)).unwrap()
		expect((await page(harness, env.thread.id)).post(bobReply.id)?.ext).toMatchObject({
			[REACTIONS_EXT_ID]: { count: 1 },
		})
	})

	it('drops the longest untouched draft over the limit and clears the ones a post used up', async () => {
		await using env = await start()
		const { harness, alice, thread, reply } = env
		const asAlice = client(harness, alice.id)
		const save = (key: string) => asAlice.post(`${DRAFTS}/save`, { key, body: key })
		const read = async (key: string) => (await asAlice.get(`${DRAFTS}/get?key=${key}`)).body.body

		vi.useFakeTimers({ toFake: ['Date'] })
		for (let i = 0; i <= DRAFTS_PER_USER; i += 1) {
			vi.setSystemTime(Date.now() + 1000)
			// oxlint-disable-next-line no-await-in-loop -- each draft must be older than the next.
			await save(`k:${i}`)
		}
		expect(await read('k:0')).toBe('')
		expect(await read('k:1')).toBe('k:1')

		await save(`reply:${thread.id}`)
		await save('note')
		await reply(alice.id, 'sent')
		expect(await read(`reply:${thread.id}`)).toBe('')
		expect(await read('note')).toBe('note')
		expect((await asAlice.post(`${DRAFTS}/save`, { key: 'Bad Key', body: 'x' })).status).toBe(422)
	})

	it('flags a thread as unread only after the member has seen it and it moves on', async () => {
		await using env = await start()
		const { harness, bob, alice, thread, reply } = env
		const unread = async () => {
			const { body } = await client(harness, bob.id).get('/threads')
			const items: ThreadDto[] = body.items
			const found = items.find((item) => item.id === thread.id)
			const state = ReadState.parse(found?.ext[READS_EXT_ID])
			return found !== undefined && found.lastPostAt > state.readThrough
		}
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.now() + 60_000)
		// Older than Bob's first look at a list, so not unread although he never opened it.
		expect(await unread()).toBe(false)
		vi.setSystemTime(Date.now() + 60_000)
		await reply(alice.id, 'news')
		expect(await unread()).toBe(true)
	})

	it('marks a reply that wakes a long-sleeping thread, and the thread only while recent', async () => {
		await using env = await start()
		const { harness, alice, thread, bobReply, reply } = env
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.now() + 200 * DAY_MS)
		const late = await reply(alice.id, 'late')

		let seen = await page(harness, thread.id)
		expect(seen.post(bobReply.id)?.ext[REVIVE_EXT_ID]).toBeUndefined()
		expect(seen.post(late.id)?.ext[REVIVE_EXT_ID]).toEqual({ dormantDays: 200 })
		expect(seen.thread.ext[REVIVE_EXT_ID]).toMatchObject({ dormantDays: 200 })

		vi.setSystemTime(Date.now() + 8 * DAY_MS)
		seen = await page(harness, thread.id)
		expect(seen.thread.ext[REVIVE_EXT_ID]).toBeUndefined()
		expect(seen.post(late.id)?.ext[REVIVE_EXT_ID]).toEqual({ dormantDays: 200 })
	})

	it('notifies only mentioned people who may see the post, once each', async () => {
		await using env = await start()
		const { core, alice, bob, carol, reply, delivered } = env
		core.registerPermissionPolicy({
			id: 'test.hidden',
			evaluate: ({ principal, action }) =>
				principal.userId === carol.id && action === 'thread.view' ? 'deny' : 'abstain',
		})
		const dan = (await core.ensureUser({ subject: 'test:dan', displayName: 'Dan' })).unwrap()
		await reply(
			bob.id,
			`${at(dan.handle)} ${at(dan.handle)} ${at(carol.handle)} ${at(alice.handle)} ${at(bob.handle)}`,
		)
		// Not the writer, not the thread's author (the reply notice covers them), not Carol.
		expect(
			delivered.filter((item) => item.kind === 'post.mention').map((item) => item.recipientId),
		).toEqual([dan.id])
	})

	it('reads mentions out of Markdown, ignoring code and capping their number', () => {
		expect(mentionedRefs('[@A](/u/alice) [x](/u/bob) [@C](/u/carol?x=1) [@D](/u/Dave)')).toEqual([
			'alice',
			'dave',
		])
		expect(mentionedRefs('```\n[@A](/u/alice)\n```')).toEqual([])
		const many = Array.from({ length: 20 }, (_, i) => `[@u](/u/user${i})`).join(' ')
		expect(mentionedRefs(many)).toHaveLength(MENTION_LIMIT)
	})

	it('restarts cleanly on a config change, removing a switched-off feature but not its data', async () => {
		await using env = await start()
		const { harness, alice, thread, bobReply } = env
		const asAlice = client(harness, alice.id)
		const react = { postId: bobReply.id, on: true }
		await asAlice.post(REACT, react)

		await harness.runtime.updateConfig('posts', { features: { reactions: false } })
		// A disposer left behind would make the next start fail with "already registered".
		expect(harness.runtime.getState('posts')?.status).toBe('running')
		expect((await asAlice.post(REACT, react)).status).toBe(404)
		expect(
			(await page(harness, thread.id)).post(bobReply.id)?.ext[REACTIONS_EXT_ID],
		).toBeUndefined()
		expect((await asAlice.get(`/ext/${MENTIONS_EXT_ID}/suggest?q=bo`)).status).toBe(200)

		await harness.runtime.updateConfig('posts', {})
		expect((await page(harness, thread.id)).post(bobReply.id)?.ext).toMatchObject({
			[REACTIONS_EXT_ID]: { count: 1 },
		})
	})
})

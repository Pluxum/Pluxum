import type { ForumNotification, MetaDto, ThreadDetailDto } from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { BasePlugin, Plugin } from '@pluxel/core'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumQuotesPlugin, QUOTES_EXT_ID, quotedTargets, quoteNoticeId } from '../src'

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
		services: [elysia(), pglite({ dataDir: 'memory://' })],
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

const QUOTED_BY = `/ext/${QUOTES_EXT_ID}/quoted-by`

/** Alice opens a topic and Carol replies in it; Bob is around to quote them. */
async function setUp(host: Host) {
	delivered.length = 0
	await host.commit((change) => {
		change.start(ForumCorePlugin.nodeAddress())
		change.start(FakeAuth.nodeAddress())
		change.start(ForumApiPlugin.nodeAddress())
		change.start(CollectingChannelPlugin.nodeAddress())
		change.start(ForumQuotesPlugin.nodeAddress())
	})
	const core = host.require(ForumCorePlugin.nodeAddress())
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
		const page = await client(host, userId).get(`/threads/${topic.id}`)
		expect(page.status).toBe(200)
		const detail: ThreadDetailDto = page.body
		const list = await client(host, userId).get(`${QUOTED_BY}?threadId=${topic.id}`)
		expect(list.status).toBe(200)
		const items: unknown[] = list.body.items
		return { ext: detail.thread.ext[QUOTES_EXT_ID], items }
	}
	const opening =
		(await core.getThread(await as(alice.id), topic.id)).unwrap().posts.items[0]?.id ?? ''
	return { core, as, alice, bob, carol, topic, opening, carolReply, other, quoted }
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
		await using host = await createHost()
		const { core, as, alice, bob, carol, topic, opening, carolReply, other, quoted } =
			await setUp(host)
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
		await using host = await createHost()
		const { core, as, alice, topic, quoted } = await setUp(host)
		;(
			await core.createPost(await as(alice.id), {
				threadId: topic.id,
				body: `as said in /t/${topic.ref}/2 and /t/${topic.ref}/99 and /t/999999`,
			})
		).unwrap()
		expect(await quoted()).toEqual({ ext: undefined, items: [] })
		expect(delivered.filter((notice) => notice.kind === 'post.quoted')).toEqual([])
	})

	it('does not notify people who quote themselves', async () => {
		await using host = await createHost()
		const { core, as, alice, topic, other, quoted } = await setUp(host)
		;(
			await core.createPost(await as(alice.id), {
				threadId: other.id,
				body: `mine: /t/${topic.ref}`,
			})
		).unwrap()
		expect((await quoted()).ext).toEqual({ quotedBy: 1 })
		expect(delivered.filter((notice) => notice.kind === 'post.quoted')).toEqual([])
	})

	it('forgets quotes when the quoting post or the quoted thread is deleted', async () => {
		await using host = await createHost()
		const { core, as, alice, bob, topic, other, quoted } = await setUp(host)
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
		const plugin = host.require(ForumQuotesPlugin.nodeAddress())
		expect(await plugin.threadQuotes([topic.id])).toEqual(new Map())
	})

	it('withdraws its data and slots when stopped and keeps the rows', async () => {
		await using host = await createHost()
		const { core, as, bob, topic, other, quoted } = await setUp(host)
		;(
			await core.createPost(await as(bob.id), { threadId: other.id, body: `/t/${topic.ref}` })
		).unwrap()
		const slots = async () => {
			const meta: MetaDto = (await client(host).get('/meta')).body
			return meta.uiSlots.map((entry) => entry.slot)
		}
		expect(await slots()).toEqual(['post.actions', 'thread.sidebar', 'post.embeds'])

		await host.stop(ForumQuotesPlugin.nodeAddress())
		expect(await slots()).toEqual([])
		expect(core.entityExtensionIds('thread')).toEqual([])
		expect(core.postHookIds()).toEqual([])
		expect((await client(host).get(`${QUOTED_BY}?threadId=${topic.id}`)).status).toBe(404)

		await host.start(ForumQuotesPlugin.nodeAddress())
		expect((await quoted()).ext).toEqual({ quotedBy: 1 })
	})
})

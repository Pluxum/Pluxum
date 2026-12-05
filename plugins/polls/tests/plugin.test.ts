import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it, vi } from 'vitest'
import type { ThreadDetailDto } from '@pluxum/domain'
import { ForumPollsPlugin, POLLS_EXT_ID } from '../src'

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

const EXT = `/ext/${POLLS_EXT_ID}`

async function setUp(host: Host) {
	await host.commit((change) => {
		change.start(ForumCorePlugin.nodeAddress())
		change.start(FakeAuth.nodeAddress())
		change.start(ForumApiPlugin.nodeAddress())
		change.start(ForumPollsPlugin.nodeAddress())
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
	const thread = (
		await core.createThread(await core.principalOf(alice.id), {
			categoryId: talk.id,
			title: 'Lunch?',
			body: 'where',
		})
	).unwrap()
	return { core, admin, alice, bob, talk, thread }
}

describe('ForumPollsPlugin', () => {
	it('lets the author add one poll and members vote, change and take back their vote', async () => {
		await using host = await createHost()
		const { core, alice, bob, thread } = await setUp(host)
		const asAlice = client(host, alice.id)
		const asBob = client(host, bob.id)
		const options = ['面', ' 饭 ', '', '饺子']

		expect((await asBob.post(`${EXT}/create`, { threadId: thread.id, options })).status).toBe(403)
		expect(
			(await asAlice.post(`${EXT}/create`, { threadId: thread.id, options: ['a', 'a'] })).status,
		).toBe(422)
		expect(
			(
				await asAlice.post(`${EXT}/create`, {
					threadId: thread.id,
					options,
					closesAt: new Date(Date.now() - 1000).toISOString(),
				})
			).status,
		).toBe(422)
		const created = await asAlice.post(`${EXT}/create`, {
			threadId: thread.id,
			options,
			multiple: true,
			closesAt: new Date(Date.now() + 60_000).toISOString(),
		})
		expect(created.status).toBe(200)
		expect(created.body.options).toEqual([
			{ text: '面', votes: 0 },
			{ text: '饭', votes: 0 },
			{ text: '饺子', votes: 0 },
		])
		expect((await asAlice.post(`${EXT}/create`, { threadId: thread.id, options })).status).toBe(409)

		expect(
			(await asBob.post(`${EXT}/vote`, { threadId: thread.id, choices: [0, 2] })).body,
		).toMatchObject({
			voters: 1,
			mine: [0, 2],
		})
		expect((await asBob.post(`${EXT}/vote`, { threadId: thread.id, choices: [3] })).status).toBe(
			422,
		)
		await asAlice.post(`${EXT}/vote`, { threadId: thread.id, choices: [2] })
		const changed = await asBob.post(`${EXT}/vote`, { threadId: thread.id, choices: [1] })
		expect(changed.body.options.map((option: { votes: number }) => option.votes)).toEqual([0, 1, 1])

		// The poll travels with the opening post, as each reader sees it.
		const page = await asBob.get(`/threads/${thread.id}`)
		const detail: ThreadDetailDto = page.body
		expect(detail.posts.items[0]?.ext[POLLS_EXT_ID]).toMatchObject({ voters: 2, mine: [1] })
		expect(detail.thread.ext[POLLS_EXT_ID]).toEqual({ open: true })
		expect((await client(host).get(`${EXT}/voters?threadId=${thread.id}&option=1`)).status).toBe(
			403,
		)

		const retracted = await asBob.post(`${EXT}/vote`, { threadId: thread.id, choices: [] })
		expect(retracted.body).toMatchObject({ voters: 1, mine: [] })

		const later = Date.now() + 120_000
		const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
		try {
			expect((await asBob.post(`${EXT}/vote`, { threadId: thread.id, choices: [0] })).status).toBe(
				422,
			)
		} finally {
			clock.mockRestore()
		}

		;(await core.deleteThread(await core.principalOf(alice.id), thread.ref)).unwrap()
		expect((await asBob.post(`${EXT}/vote`, { threadId: thread.id, choices: [0] })).status).toBe(
			404,
		)
	})

	it('names the voters of a poll whose voters are public', async () => {
		await using host = await createHost()
		const { alice, bob, thread } = await setUp(host)
		await client(host, alice.id).post(`${EXT}/create`, {
			threadId: thread.id,
			options: ['yes', 'no'],
			publicVoters: true,
		})
		await client(host, bob.id).post(`${EXT}/vote`, { threadId: thread.id, choices: [0] })
		const voters = await client(host).get(`${EXT}/voters?threadId=${thread.id}&option=0`)
		expect(voters.body).toEqual({
			items: [{ id: bob.id, handle: expect.any(String), displayName: 'Bob' }],
			total: 1,
		})
	})

	it('enforces per-category polls.create and polls.vote permission nodes', async () => {
		await using host = await createHost()
		const { core, admin, alice, bob, talk, thread } = await setUp(host)
		const asAlice = client(host, alice.id)
		const asBob = client(host, bob.id)

		;(
			await core.setRoleGrant(admin, 'member', {
				node: 'polls.create',
				categoryId: talk.id,
				value: false,
			})
		).unwrap()
		expect(
			(await asAlice.post(`${EXT}/create`, { threadId: thread.id, options: ['a', 'b'] })).status,
		).toBe(403)

		;(
			await core.setRoleGrant(admin, 'member', {
				node: 'polls.create',
				categoryId: talk.id,
				value: null,
			})
		).unwrap()
		expect(
			(await asAlice.post(`${EXT}/create`, { threadId: thread.id, options: ['a', 'b'] })).status,
		).toBe(200)

		;(
			await core.setRoleGrant(admin, 'member', {
				node: 'polls.vote',
				categoryId: talk.id,
				value: false,
			})
		).unwrap()
		expect((await asBob.post(`${EXT}/vote`, { threadId: thread.id, choices: [0] })).status).toBe(
			403,
		)
	})
})

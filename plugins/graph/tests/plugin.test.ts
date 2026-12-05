import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { ForumForksPlugin } from '@pluxum/forks'
import { ForumQuotesPlugin } from '@pluxum/quotes'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumGraphPlugin } from '../src'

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
		return { status: response.status, body: text ? JSON.parse(text) : undefined }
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

describe('ForumGraphPlugin', () => {
	it('aggregates quote and fork edges into a visibility-filtered relation graph', async () => {
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumQuotesPlugin.nodeAddress())
			change.start(ForumForksPlugin.nodeAddress())
			change.start(ForumGraphPlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const adminP = await core.principalOf(adminUser.id)
		const aliceP = await core.principalOf(alice.id)

		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
		const secret = (await core.createCategory(adminP, { name: 'Secret', slug: 'secret' })).unwrap()
		;(
			await core.setRoleGrant(adminP, 'guest', {
				node: 'category.view',
				categoryId: secret.id,
				value: false,
			})
		).unwrap()
		;(
			await core.setRoleGrant(adminP, 'member', {
				node: 'category.view',
				categoryId: secret.id,
				value: false,
			})
		).unwrap()
		;(
			await core.setRoleGrant(adminP, 'admin', {
				node: 'category.view',
				categoryId: secret.id,
				value: true,
			})
		).unwrap()

		const threadA = (
			await core.createThread(aliceP, { categoryId: talk.id, title: 'Topic A', body: 'root post' })
		).unwrap()
		const openA = await core.openingPostIdOf(threadA.id)
		if (!openA) throw new Error('missing openA')

		// Fork A -> B
		const forked = await client(host, alice.id).post('/ext/forum-forks/create', {
			postId: openA,
			categoryId: talk.id,
			title: 'Fork B',
			body: 'forked child',
		})
		expect(forked.status).toBe(200)
		const threadBRef = String(forked.body.threadRef)

		// Thread C quotes Fork B
		const threadC = (
			await core.createThread(aliceP, {
				categoryId: talk.id,
				title: 'Quote C',
				body: `See [Fork B](/t/${threadBRef})`,
			})
		).unwrap()

		// Secret Thread D quotes Topic A
		const threadD = (
			await core.createThread(adminP, {
				categoryId: secret.id,
				title: 'Secret D',
				body: `Internal note on [Topic A](/t/${threadA.ref})`,
			})
		).unwrap()

		// Guest sees A -> B -> C (2-hop) and never sees Secret D.
		const guestGraph = await client(host).get(
			`/ext/forum-graph/neighborhood?threadId=${threadA.id}&depth=2`,
		)
		expect(guestGraph.status).toBe(200)
		const guestNodes: unknown[] = Array.isArray(guestGraph.body.nodes) ? guestGraph.body.nodes : []
		const guestIds = guestNodes.map((n) =>
			typeof n === 'object' && n !== null && 'id' in n ? String(n.id) : '',
		)
		expect(guestIds).toContain(threadA.id)
		expect(guestIds).toContain(String(forked.body.threadId))
		expect(guestIds).toContain(threadC.id)
		expect(guestIds).not.toContain(threadD.id)

		// Admin sees all 4 nodes and 4 edges (A->B fork, B->A backlink quote, C->B quote, D->A quote).
		const adminGraph = await client(host, adminUser.id).get('/ext/forum-graph/overview')
		expect(adminGraph.body.nodes).toHaveLength(4)
		expect(adminGraph.body.edges).toHaveLength(4)
	})
})

import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { ForumReactionsPlugin } from '@pluxum/reactions'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumDigestPlugin } from '../src'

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

describe('ForumDigestPlugin', () => {
	it('tracks away watermark, shows visible recap, dismisses it, and sends weekly digest', async () => {
		const sentMails: Array<Readonly<{ to: string; subject: string; text: string }>> = []
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumReactionsPlugin.nodeAddress())
			change.start(ForumDigestPlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const auth = host.require(FakeAuth.nodeAddress())
		const digest = host.require(ForumDigestPlugin.nodeAddress())

		auth.registerMailer({
			canSend: () => true,
			sendTransactional: (msg) => {
				sentMails.push(msg)
				return true
			},
		})

		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		await core.setContactEmail(adminUser.id, 'admin@example.com')
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
		await core.setContactEmail(bob.id, 'bob@example.com')

		const adminP = await core.principalOf(adminUser.id)
		const bobP = await core.principalOf(bob.id)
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

		// Initial touch sets watermark before the new posts.
		const t0 = new Date(Date.now() - 48 * 3_600_000).toISOString()
		const bobsThread = (
			await core.createThread(bobP, { categoryId: talk.id, title: 'Bobs Topic', body: 'hello' })
		).unwrap()
		await client(host, bob.id).post('/ext/forum-digest/touch', { nowIso: t0 })

		// While Bob is away: reply to Bob's thread, a public thread, and a secret thread.
		await core.createPost(adminP, {
			threadId: bobsThread.id,
			body: 'Admin replied while you slept',
		})
		await core.createThread(adminP, { categoryId: talk.id, title: 'Hot News', body: 'big news' })
		await core.createThread(adminP, {
			categoryId: secret.id,
			title: 'Classified',
			body: 'do not leak',
		})

		// Bob returns 48h later -> triggers away recap; secret thread is excluded.
		const touchedBack = await client(host, bob.id).post('/ext/forum-digest/touch', {
			nowIso: new Date().toISOString(),
		})
		expect(touchedBack.body.awaySince).toBeTruthy()

		const recap = await client(host, bob.id).get('/ext/forum-digest/recap')
		expect(recap.status).toBe(200)
		expect(recap.body.show).toBe(true)
		expect(recap.body.repliedThreads).toHaveLength(1)
		const hotList: unknown[] = Array.isArray(recap.body.hotThreads) ? recap.body.hotThreads : []
		const hotTitles = hotList.map((t: unknown) =>
			typeof t === 'object' && t !== null && 'title' in t ? String(t.title) : '',
		)
		expect(hotTitles).toContain('Hot News')
		expect(hotTitles).not.toContain('Classified')

		// Dismiss hides it.
		await client(host, bob.id).post('/ext/forum-digest/dismiss', {})
		const afterDismiss = await client(host, bob.id).get('/ext/forum-digest/recap')
		expect(afterDismiss.body.show).toBe(false)

		// Weekly digest emails Bob & Admin once, and respects opt-out.
		const firstSend = await digest.runWeeklyDigest()
		expect(firstSend.sent).toBe(2)
		expect(sentMails).toHaveLength(2)
		const secondSend = await digest.runWeeklyDigest(Date.now() + 60_000)
		expect(secondSend.sent).toBe(0)

		await client(host, bob.id).post('/ext/forum-digest/set-preferences', { weeklyEnabled: false })
		const nextWeekSend = await digest.runWeeklyDigest(Date.now() + 8 * 86_400_000)
		expect(nextWeekSend.sent).toBe(1)
	})
})

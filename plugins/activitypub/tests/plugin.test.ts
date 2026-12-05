import { generateKeyPairSync } from 'node:crypto'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumActivityPubPlugin } from '../src'
import { signRequestHeaders } from '../src/signatures'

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

describe('ForumActivityPubPlugin', () => {
	it('serves WebFinger, NodeInfo, Actor/Outbox, verifies signed Follow -> Accept, and blocks private notes', async () => {
		const deliveries: Array<{
			url: string
			method: string
			headers: Record<string, string>
			body: string
		}> = []
		const remotePair = generateKeyPairSync('rsa', {
			modulusLength: 2048,
			publicKeyEncoding: { type: 'spki', format: 'pem' },
			privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		})
		const remoteActor = 'https://remote.example/users/carol'
		const remoteInbox = 'https://remote.example/users/carol/inbox'

		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumActivityPubPlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const ap = host.require(ForumActivityPubPlugin.nodeAddress())

		ap.setFetchForTest((input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
			if (url === remoteActor) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							id: remoteActor,
							type: 'Person',
							inbox: remoteInbox,
							publicKey: {
								id: `${remoteActor}#main-key`,
								owner: remoteActor,
								publicKeyPem: remotePair.publicKey,
							},
						}),
						{ status: 200, headers: { 'content-type': 'application/activity+json' } },
					),
				)
			}
			const headers: Record<string, string> = {}
			if (init?.headers && typeof init.headers === 'object') {
				for (const [k, v] of Object.entries(init.headers)) {
					if (typeof v === 'string') headers[k] = v
				}
			}
			deliveries.push({
				url,
				method: init?.method ?? 'GET',
				headers,
				body: typeof init?.body === 'string' ? init.body : '',
			})
			return Promise.resolve(new Response('Accepted', { status: 202 }))
		})

		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const alice = (
			await core.ensureUser({ subject: 'test:alice', displayName: 'Alice', handleHint: 'alice' })
		).unwrap()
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
			await core.setRoleGrant(adminP, 'admin', {
				node: 'category.view',
				categoryId: secret.id,
				value: true,
			})
		).unwrap()

		const pubThread = (
			await core.createThread(aliceP, {
				categoryId: talk.id,
				title: 'Hello Fediverse',
				body: 'Public note',
			})
		).unwrap()
		const privPost = (
			await core.createThread(adminP, {
				categoryId: secret.id,
				title: 'Internal',
				body: 'Private secret',
			})
		).unwrap()
		const pubOpenId = await core.openingPostIdOf(pubThread.id)
		const privOpenId = await core.openingPostIdOf(privPost.id)

		// WebFinger + NodeInfo + Actor + Notes privacy
		const wf = await host.http.fetch(
			new Request(
				new URL('/.well-known/webfinger?resource=acct:alice@forum.example', host.http.origin),
			),
		)
		expect(wf.status).toBe(200)
		const wfJson = await wf.json()
		expect(wfJson.links[0].href).toBe('https://forum.example/ap/users/alice')

		const ni = await host.http.fetch(new Request(new URL('/nodeinfo/2.0', host.http.origin)))
		expect(ni.status).toBe(200)
		expect((await ni.json()).protocols).toContain('activitypub')

		const actorRes = await host.http.fetch(
			new Request(new URL('/ap/users/alice', host.http.origin)),
		)
		expect(actorRes.status).toBe(200)
		expect((await actorRes.json()).publicKey.publicKeyPem).toContain('BEGIN PUBLIC KEY')

		const privRes = await host.http.fetch(
			new Request(new URL(`/ap/notes/${privOpenId}`, host.http.origin)),
		)
		expect(privRes.status).toBe(404)
		const pubRes = await host.http.fetch(
			new Request(new URL(`/ap/notes/${pubOpenId}`, host.http.origin)),
		)
		expect(pubRes.status).toBe(200)

		// Unsigned inbox delivery is rejected 401.
		const followBody = JSON.stringify({
			id: 'https://remote.example/activities/follow-1',
			type: 'Follow',
			actor: remoteActor,
			object: 'https://forum.example/ap/users/alice',
		})
		const unsignedInbox = await host.http.fetch(
			new Request(new URL('/ap/users/alice/inbox', host.http.origin), {
				method: 'POST',
				headers: { 'content-type': 'application/activity+json' },
				body: followBody,
			}),
		)
		expect(unsignedInbox.status).toBe(401)

		// Signed Follow succeeds and triggers signed Accept(Follow) outbound delivery.
		const inboxUrl = new URL('/ap/users/alice/inbox', host.http.origin)
		const sigHeaders = signRequestHeaders(
			new URL(inboxUrl.pathname, 'https://forum.example'),
			'POST',
			followBody,
			`${remoteActor}#main-key`,
			remotePair.privateKey,
		)
		const signedInbox = await host.http.fetch(
			new Request(inboxUrl, {
				method: 'POST',
				headers: {
					...sigHeaders,
					host: inboxUrl.host,
					'content-type': 'application/activity+json',
				},
				body: followBody,
			}),
		)
		expect(signedInbox.status).toBe(202)
		expect(deliveries.some((d) => d.url === remoteInbox && d.body.includes('"Accept"'))).toBe(true)

		// Publishing a new public post pushes signed Create(Note) to Carol's inbox!
		const second = (
			await core.createThread(aliceP, {
				categoryId: talk.id,
				title: 'Federated 2',
				body: 'New federated post',
			})
		).unwrap()
		expect(second.id).toBeTruthy()
		expect(
			deliveries.some(
				(d) =>
					d.url === remoteInbox &&
					d.body.includes('"Create"') &&
					d.headers.Signature?.includes('rsa-sha256'),
			),
		).toBe(true)
	})
})

import { generateKeyPairSync } from 'node:crypto'
import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createFakeAuthPlugin, createTestRuntime } from '@pluxum/runtime/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACTIVITYPUB_MIGRATIONS_DIR, ForumActivityPubPlugin } from '../../src/index.ts'
import { signRequestHeaders } from '../../src/activitypub/signatures.ts'

const FakeAuth = createFakeAuthPlugin({ publicOrigin: 'https://forum.example' })

afterEach(() => {
	vi.restoreAllMocks()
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

		vi.spyOn(ForumActivityPubPlugin.prototype, 'sendHttp').mockImplementation((url, init) => {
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
			if (init?.headers && typeof init.headers === 'object' && !(init.headers instanceof Headers)) {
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

		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumActivityPubPlugin, { migrations: ACTIVITYPUB_MIGRATIONS_DIR })
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')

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
		const wf = await harness.request('/.well-known/webfinger?resource=acct:alice@forum.example')
		expect(wf.status).toBe(200)
		const wfJson = await wf.json()
		expect(wfJson.links[0].href).toBe('https://forum.example/ap/users/alice')

		const ni = await harness.request('/nodeinfo/2.0')
		expect(ni.status).toBe(200)
		expect((await ni.json()).protocols).toContain('activitypub')

		const actorRes = await harness.request('/ap/users/alice')
		expect(actorRes.status).toBe(200)
		expect((await actorRes.json()).publicKey.publicKeyPem).toContain('BEGIN PUBLIC KEY')

		const privRes = await harness.request(`/ap/notes/${privOpenId}`)
		expect(privRes.status).toBe(404)
		const pubRes = await harness.request(`/ap/notes/${pubOpenId}`)
		expect(pubRes.status).toBe(200)

		// Unsigned inbox delivery is rejected 401.
		const followBody = JSON.stringify({
			id: 'https://remote.example/activities/follow-1',
			type: 'Follow',
			actor: remoteActor,
			object: 'https://forum.example/ap/users/alice',
		})
		const unsignedInbox = await harness.request('/ap/users/alice/inbox', {
			method: 'POST',
			headers: { 'content-type': 'application/activity+json' },
			body: followBody,
		})
		expect(unsignedInbox.status).toBe(401)

		// Signed Follow succeeds and triggers signed Accept(Follow) outbound delivery.
		const inboxUrl = new URL('/ap/users/alice/inbox', 'http://pluxum.test')
		const sigHeaders = signRequestHeaders(
			new URL(inboxUrl.pathname, 'https://forum.example'),
			'POST',
			followBody,
			`${remoteActor}#main-key`,
			remotePair.privateKey,
		)
		const signedInbox = await harness.request('/ap/users/alice/inbox', {
			method: 'POST',
			headers: {
				...sigHeaders,
				host: inboxUrl.host,
				'content-type': 'application/activity+json',
			},
			body: followBody,
		})
		expect(signedInbox.status).toBe(202)
		await vi.waitFor(() => {
			expect(deliveries.some((d) => d.url === remoteInbox && d.body.includes('"Accept"'))).toBe(
				true,
			)
		})

		// Publishing a new public post pushes signed Create(Note) to Carol's inbox!
		const second = (
			await core.createThread(aliceP, {
				categoryId: talk.id,
				title: 'Federated 2',
				body: 'New federated post',
			})
		).unwrap()
		expect(second.id).toBeTruthy()
		await vi.waitFor(() => {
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

	it('withdraws profile slot and disables endpoints when enabled is false', async () => {
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumActivityPubPlugin, {
			migrations: ACTIVITYPUB_MIGRATIONS_DIR,
			initialConfig: { enabled: false },
		})
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		expect(core.uiSlots().some((entry) => entry.extId === 'forum-activitypub')).toBe(false)

		const wf = await harness.request('/.well-known/webfinger?resource=acct:alice@forum.example')
		expect(wf.status).toBe(404)
	})
})

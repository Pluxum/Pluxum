import { generateKeyPairSync } from 'node:crypto'
import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createFakeAuthPlugin, createTestRuntime } from '@pluxum/runtime/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	ACTIVITYPUB_MIGRATIONS_DIR,
	activitypubTables,
	apFollowers,
	apKeys,
	ForumActivityPubPlugin,
} from '../../src/index.ts'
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

	it('updates and withdraws only what it sent, and says nothing about anonymous or private posts', async () => {
		const sent: Array<{ type: string; object: unknown }> = []
		vi.spyOn(ForumActivityPubPlugin.prototype, 'sendHttp').mockImplementation(async (_, init) => {
			sent.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'))
			return new Response(null, { status: 202 })
		})
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumActivityPubPlugin, { migrations: ACTIVITYPUB_MIGRATIONS_DIR })
		await harness.runtime.startAll()
		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		core.registerAnonymityPolicy({ allowsOptIn: () => true, category: () => false })
		const boss = (await core.ensureUser({ subject: 'test:boss', displayName: 'Boss' })).unwrap()
		;(await core.grantRole(boss.id, 'admin')).unwrap()
		const user = (
			await core.ensureUser({ subject: 'test:alice', displayName: 'Alice', handleHint: 'alice' })
		).unwrap()
		const admin = await core.principalOf(boss.id)
		const alice = await core.principalOf(user.id)
		const talk = (await core.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
		const secret = (await core.createCategory(admin, { name: 'Secret', slug: 'secret' })).unwrap()
		;(
			await core.setRoleGrant(admin, 'guest', {
				node: 'category.view',
				categoryId: secret.id,
				value: false,
			})
		).unwrap()

		// An older version kept the private key in the row itself.
		const pair = generateKeyPairSync('rsa', {
			modulusLength: 2048,
			publicKeyEncoding: { type: 'spki', format: 'pem' },
			privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		})
		const db = harness.db.drizzle(activitypubTables)
		await db
			.insert(apKeys)
			.values({ userId: user.id, publicKeyPem: pair.publicKey, privateKeyPem: pair.privateKey })
		await db.insert(apFollowers).values({
			userId: user.id,
			actorUri: 'https://remote.example/users/carol',
			inboxUri: 'https://remote.example/users/carol/inbox',
		})

		// Written before anyone followed, or never public: unknown to other servers.
		const write = async (title: string, options: { anonymous?: boolean; categoryId?: string }) =>
			(
				await core.createThread(alice, { categoryId: talk.id, title, body: 'before', ...options })
			).unwrap()
		const hidden = await write('Anonymous', { anonymous: true })
		const inside = await write('Private', { categoryId: secret.id })
		for (const { id } of [hidden, inside]) {
			// oxlint-disable-next-line no-await-in-loop -- in order.
			const postId = await core.openingPostIdOf(id)
			// oxlint-disable-next-line no-await-in-loop -- in order.
			;(await core.updatePost(admin, postId!, { body: 'after' })).unwrap()
			// oxlint-disable-next-line no-await-in-loop -- in order.
			;(await core.deleteThread(admin, id)).unwrap()
		}

		const open = await write('Open', {})
		const openPost = await core.openingPostIdOf(open.id)
		await vi.waitFor(() => expect(sent.map(({ type }) => type)).toEqual(['Create']))
		;(await core.updatePost(alice, openPost!, { body: 'after' })).unwrap()
		await vi.waitFor(() => expect(sent.map(({ type }) => type)).toEqual(['Create', 'Update']))
		// Moved out of public sight, it is asked back, once.
		;(await core.updateThread(admin, open.id, { categoryId: secret.id })).unwrap()
		await vi.waitFor(() => expect(sent).toHaveLength(3))
		expect(sent[2]).toMatchObject({
			type: 'Delete',
			object: `https://forum.example/ap/notes/${openPost}`,
		})
		;(await core.deleteThread(admin, open.id)).unwrap()
		await new Promise((resolve) => setTimeout(resolve, 200))
		expect(sent).toHaveLength(3)

		const [row] = await db.select().from(apKeys)
		expect(row?.publicKeyPem).toBe(pair.publicKey)
		expect(row?.privateKeyPem).not.toContain('PRIVATE KEY')
	})
})

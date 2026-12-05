import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumSchedulePlugin, SCHEDULE_EXT_ID } from '../src'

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
		patch: (path: string, payload: unknown) =>
			send(
				new Request(url(path), {
					method: 'PATCH',
					headers: { ...identity, 'content-type': 'application/json' },
					body: JSON.stringify(payload),
				}),
			),
	}
}

describe('ForumSchedulePlugin', () => {
	it('publishes scheduled threads when due and seals time capsules without leaking until unlock', async () => {
		const delivered: unknown[] = []
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumSchedulePlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const schedule = host.require(ForumSchedulePlugin.nodeAddress())
		core.registerNotificationChannel({
			id: 'test.capture',
			deliver: (n) => {
				delivered.push(n)
			},
		})
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
		const adminP = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()

		const now = Date.now()
		const oneHourLater = new Date(now + 3_600_000).toISOString()
		const oneDayLater = new Date(now + 86_400_000).toISOString()

		// Past schedule time is rejected.
		const past = await client(host, alice.id).post('/ext/forum-schedule/create', {
			kind: 'thread',
			categoryId: talk.id,
			title: 'Old',
			body: 'x',
			scheduledAt: new Date(now - 60_000).toISOString(),
		})
		expect(past.status).toBe(422)

		// Scheduled thread sits pending until due, or can be cancelled.
		const queued = await client(host, alice.id).post('/ext/forum-schedule/create', {
			kind: 'thread',
			categoryId: talk.id,
			title: 'Timed Launch',
			body: 'Published on time!',
			scheduledAt: oneHourLater,
		})
		expect(queued.status).toBe(200)
		const toCancel = await client(host, alice.id).post('/ext/forum-schedule/create', {
			kind: 'thread',
			categoryId: talk.id,
			title: 'Will Cancel',
			body: 'nope',
			scheduledAt: oneHourLater,
		})
		await client(host, alice.id).post('/ext/forum-schedule/cancel', { id: toCancel.body.id })

		// Time capsule hides secret text completely until unlockAt.
		const capsule = await client(host, alice.id).post('/ext/forum-schedule/create-capsule', {
			categoryId: talk.id,
			title: '2027 Predictions',
			body: 'SECRET_PREDICTION_PAYLOAD',
			unlockAt: oneDayLater,
		})
		expect(capsule.status).toBe(200)
		const capId: unknown = capsule.body.threadId
		const capPostId: unknown = capsule.body.postId
		if (typeof capId !== 'string' || typeof capPostId !== 'string') {
			throw new Error('missing capsule ids')
		}

		const sealedView = await client(host, bob.id).get(`/threads/${capId}`)
		expect(JSON.stringify(sealedView.body)).not.toContain('SECRET_PREDICTION_PAYLOAD')
		expect(sealedView.body.thread.ext[SCHEDULE_EXT_ID].unlocked).toBe(false)

		// Author cannot edit sealed capsule body before unlock.
		const editBlocked = await client(host, alice.id).patch(`/posts/${capPostId}`, {
			body: 'overwrite',
		})
		expect(editBlocked.status).toBe(403)

		// Bob subscribes for unlock reminder.
		const sub = await client(host, bob.id).post('/ext/forum-schedule/subscribe', {
			postId: capPostId,
		})
		expect(sub.body.subscribed).toBe(true)
		expect(sub.body.subscriberCount).toBe(1)

		// At +2h: scheduled thread publishes, capsule stays sealed.
		const ticks = await Promise.all([
			schedule.tick(now + 2 * 3_600_000),
			schedule.tick(now + 2 * 3_600_000),
		])
		expect(ticks.reduce((sum, tick) => sum + tick.published, 0)).toBe(1)
		expect(ticks.every((tick) => tick.unlocked === 0)).toBe(true)

		const mine = await client(host, alice.id).get('/ext/forum-schedule/mine')
		const rawItems: unknown[] = Array.isArray(mine.body.items) ? mine.body.items : []
		const statuses = new Map<string, string>(
			rawItems.flatMap((item: unknown) =>
				typeof item === 'object' &&
				item !== null &&
				'id' in item &&
				typeof item.id === 'string' &&
				'status' in item &&
				typeof item.status === 'string'
					? [[item.id, item.status] as const]
					: [],
			),
		)
		expect(statuses.get(String(queued.body.id))).toBe('published')
		expect(statuses.get(String(toCancel.body.id))).toBe('cancelled')

		// At +2d: time capsule unlocks, updates body, and notifies Alice + Bob.
		const tick2 = await schedule.tick(now + 2 * 86_400_000)
		expect(tick2).toEqual({ published: 0, unlocked: 1 })
		const unlockedView = await client(host, bob.id).get(`/threads/${capId}`)
		expect(unlockedView.body.posts.items[0].bodyHtml).toContain('SECRET_PREDICTION_PAYLOAD')
		expect(unlockedView.body.thread.ext[SCHEDULE_EXT_ID].unlocked).toBe(true)
		expect(delivered).toHaveLength(2)
	})
})

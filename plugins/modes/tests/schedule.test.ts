import { ForumApiPlugin } from '@pluxum/api'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ForumModesPlugin, MODES_MIGRATIONS_DIR, SCHEDULE_EXT_ID, ScheduleFeature } from '../src'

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
		return { status: response.status, body: text ? JSON.parse(text) : undefined }
	}
	return {
		get: (path: string) => send(path, { headers: identity }),
		post: (path: string, payload: unknown) =>
			send(path, {
				method: 'POST',
				headers: { ...identity, 'content-type': 'application/json' },
				body: JSON.stringify(payload),
			}),
		patch: (path: string, payload: unknown) =>
			send(path, {
				method: 'PATCH',
				headers: { ...identity, 'content-type': 'application/json' },
				body: JSON.stringify(payload),
			}),
	}
}

describe('ForumModesPlugin (schedule)', () => {
	it('publishes scheduled threads when due and seals time capsules without leaking until unlock', async () => {
		let tick:
			| ((nowMs?: number) => Promise<Readonly<{ published: number; unlocked: number }>>)
			| undefined
		const rawStart: unknown = Object.getOwnPropertyDescriptor(
			ScheduleFeature.prototype,
			'start',
		)?.value
		if (typeof rawStart !== 'function') throw new Error('ScheduleFeature.prototype.start missing')
		const startSpy = vi.spyOn(ScheduleFeature.prototype, 'start').mockImplementation(function (
			this: ScheduleFeature,
		) {
			tick = (nowMs) => this.tick(nowMs)
			return Promise.resolve(Reflect.apply(rawStart, this, [])).then(() => undefined)
		})
		onTestFinished(() => startSpy.mockRestore())

		const delivered: unknown[] = []
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumModesPlugin, { migrations: MODES_MIGRATIONS_DIR })
		await harness.runtime.startAll()
		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		if (!tick) throw new Error('schedule tick was not captured')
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
		const past = await client(harness, alice.id).post('/ext/forum-schedule/create', {
			kind: 'thread',
			categoryId: talk.id,
			title: 'Old',
			body: 'x',
			scheduledAt: new Date(now - 60_000).toISOString(),
		})
		expect(past.status).toBe(422)

		// Scheduled thread sits pending until due, or can be cancelled.
		const queued = await client(harness, alice.id).post('/ext/forum-schedule/create', {
			kind: 'thread',
			categoryId: talk.id,
			title: 'Timed Launch',
			body: 'Published on time!',
			scheduledAt: oneHourLater,
		})
		expect(queued.status).toBe(200)
		const toCancel = await client(harness, alice.id).post('/ext/forum-schedule/create', {
			kind: 'thread',
			categoryId: talk.id,
			title: 'Will Cancel',
			body: 'nope',
			scheduledAt: oneHourLater,
		})
		await client(harness, alice.id).post('/ext/forum-schedule/cancel', { id: toCancel.body.id })

		// Time capsule hides secret text completely until unlockAt.
		const capsule = await client(harness, alice.id).post('/ext/forum-schedule/create-capsule', {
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

		const sealedView = await client(harness, bob.id).get(`/threads/${capId}`)
		expect(JSON.stringify(sealedView.body)).not.toContain('SECRET_PREDICTION_PAYLOAD')
		expect(sealedView.body.thread.ext[SCHEDULE_EXT_ID].unlocked).toBe(false)

		// Author cannot edit sealed capsule body before unlock.
		const editBlocked = await client(harness, alice.id).patch(`/posts/${capPostId}`, {
			body: 'overwrite',
		})
		expect(editBlocked.status).toBe(403)

		// Bob subscribes for unlock reminder.
		const sub = await client(harness, bob.id).post('/ext/forum-schedule/subscribe', {
			postId: capPostId,
		})
		expect(sub.body.subscribed).toBe(true)
		expect(sub.body.subscriberCount).toBe(1)

		// At +2h: scheduled thread publishes concurrently without double-publishing; capsule stays sealed.
		const ticks = await Promise.all([tick(now + 2 * 3_600_000), tick(now + 2 * 3_600_000)])
		expect(ticks.reduce((sum, item) => sum + item.published, 0)).toBe(1)
		expect(ticks.every((item) => item.unlocked === 0)).toBe(true)

		const mine = await client(harness, alice.id).get('/ext/forum-schedule/mine')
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
		const tick2 = await tick(now + 2 * 86_400_000)
		expect(tick2).toEqual({ published: 0, unlocked: 1 })
		const unlockedView = await client(harness, bob.id).get(`/threads/${capId}`)
		expect(unlockedView.body.posts.items[0].bodyHtml).toContain('SECRET_PREDICTION_PAYLOAD')
		expect(unlockedView.body.thread.ext[SCHEDULE_EXT_ID].unlocked).toBe(true)
		expect(delivered).toHaveLength(2)
	})
})

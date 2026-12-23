import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { failure, type ForumNotification } from '@pluxum/domain'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ForumModesPlugin, MODES_MIGRATIONS_DIR, SCHEDULE_EXT_ID, ScheduleFeature } from '../src'

const FakeAuth = createFakeAuthPlugin()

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
		// Running it by hand does what the cron does; nothing is due yet.
		const modes = harness.runtime.getService('modes')
		expect(await modes?.runScheduled()).toEqual({ published: 0, unlocked: 0 })
		const tick2 = await tick(now + 2 * 86_400_000)
		expect(tick2).toEqual({ published: 0, unlocked: 1 })
		const unlockedView = await client(harness, bob.id).get(`/threads/${capId}`)
		expect(unlockedView.body.posts.items[0].bodyHtml).toContain('SECRET_PREDICTION_PAYLOAD')
		expect(unlockedView.body.thread.ext[SCHEDULE_EXT_ID].unlocked).toBe(true)
		expect(delivered).toHaveLength(2)

		await harness.runtime.updateConfig('modes', { features: { schedule: false } })
		await expect(harness.runtime.getService('modes')?.runScheduled()).rejects.toThrow(
			'switched off',
		)
	})

	it('checks queued text up front, retries what waiting can lift and reports what it cannot', async () => {
		let tick: ((nowMs?: number) => Promise<unknown>) | undefined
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

		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumModesPlugin, { migrations: MODES_MIGRATIONS_DIR })
		await harness.runtime.startAll()
		const core = harness.runtime.getService('forum')
		if (!core || !tick) throw new Error('the forum is not ready')
		const delivered: ForumNotification[] = []
		core.registerNotificationChannel({
			id: 'test.capture',
			deliver: (n) => {
				delivered.push(n)
			},
		})
		let limited = false
		let refuseThreads = false
		let refuseEdits = false
		core.registerPostHook({
			id: 'test.rules',
			admit: () =>
				limited
					? failure('rate_limited', 'rate.limited', { bucket: 'replies', seconds: 600 })
					: undefined,
			beforeWrite: (event) => {
				const blocked =
					('body' in event && event.body.includes('forbidden-word')) ||
					(refuseThreads && event.kind === 'thread.create') ||
					(refuseEdits && event.kind === 'post.update')
				return blocked ? failure('invalid', 'content.banned_words') : undefined
			},
		})
		const admin = (await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })).unwrap()
		;(await core.grantRole(admin.id, 'admin')).unwrap()
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
		const talk = (
			await core.createCategory(await core.principalOf(admin.id), { name: 'Talk', slug: 'talk' })
		).unwrap()
		const now = Date.now()
		const later = new Date(now + 3_600_000).toISOString()
		const queue = (title: string, body = 'body') =>
			client(harness, alice.id).post('/ext/forum-schedule/create', {
				kind: 'thread',
				categoryId: talk.id,
				title,
				body,
				scheduledAt: later,
			})

		// What posting would refuse is refused when queued.
		expect((await queue('Bad', 'a forbidden-word here')).status).toBe(422)
		const sealedBad = await client(harness, alice.id).post('/ext/forum-schedule/create-capsule', {
			categoryId: talk.id,
			title: 'Bad',
			body: 'a forbidden-word here',
			unlockAt: later,
		})
		expect(sealedBad.status).toBe(422)

		// A rate limit postpones; a refusal of the content ends it and tells the author.
		const queued = await queue('Postponed')
		limited = true
		await tick(now + 3_700_000)
		const waiting = await client(harness, alice.id).get('/ext/forum-schedule/mine')
		expect(waiting.body.items[0]).toMatchObject({ id: queued.body.id, status: 'pending' })
		limited = false
		refuseThreads = true
		await tick(now + 3_700_000)
		expect(delivered).toHaveLength(0)
		await tick(now + 3_700_000 + 601_000)
		const failed = await client(harness, alice.id).get('/ext/forum-schedule/mine')
		expect(failed.body.items[0]).toMatchObject({
			status: 'failed',
			body: 'body',
			error: { key: 'content.banned_words' },
		})
		expect(delivered.map((n) => n.titleKey)).toEqual(['notice.schedule_failed'])
		refuseThreads = false

		// The queue holds a limited number of posts per member.
		for (let i = 0; i < 20; i += 1) {
			// oxlint-disable-next-line no-await-in-loop -- the limit counts what is already queued.
			expect((await queue(`Post ${i}`)).status).toBe(200)
		}
		const over = await queue('One too many')
		expect(over.body.error.key).toBe('quota.reached')

		// A capsule that cannot be opened backs off, gives up and hands the text back.
		const capsule = await client(harness, bob.id).post('/ext/forum-schedule/create-capsule', {
			categoryId: talk.id,
			title: 'Stuck',
			body: 'sealed words',
			unlockAt: later,
		})
		refuseEdits = true
		let at = now + 3_700_000
		for (let attempt = 0; attempt < 5; attempt += 1) {
			// oxlint-disable-next-line no-await-in-loop -- each attempt follows the last.
			await tick(at)
			at += 3_600_000
		}
		const forAuthor = await client(harness, bob.id).get(`/threads/${capsule.body.threadId}`)
		expect(forAuthor.body.posts.items[0].ext[SCHEDULE_EXT_ID]).toMatchObject({
			failed: true,
			sealedBody: 'sealed words',
		})
		const forOthers = await client(harness, alice.id).get(`/threads/${capsule.body.threadId}`)
		expect(JSON.stringify(forOthers.body)).not.toContain('sealed words')
		expect(delivered.map((n) => n.titleKey)).toContain('notice.capsule_failed')
		refuseEdits = false
		const edit = await client(harness, bob.id).patch(`/posts/${capsule.body.postId}`, {
			body: 'by hand',
		})
		expect(edit.status).toBe(200)
	})
})

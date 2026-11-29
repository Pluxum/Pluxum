import { BasePlugin, parsePluginNodeAddress, Plugin } from '@pluxel/core'
import { defineRedisScript, Redis } from '@pluxel/plugin-redis'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumRedisPlugin } from '@pluxum/redis'
import { RedisWorkbench } from '../src/workbench'

const connection = (url: string) => ({
	id: 'session',
	url,
	database: 0,
	connectTimeoutMs: 1_000,
	commandQueueMaxLength: 100,
	disableOfflineQueue: true,
	pingIntervalMs: 0,
})

@Plugin()
class RedisConsumer extends BasePlugin {
	constructor(readonly redis: Redis) {
		super()
	}
}

const Increment = defineRedisScript<readonly [string], readonly [string], number>({
	name: 'forum.test.increment',
	numberOfKeys: 1,
	source: `return redis.call('INCRBY', KEYS[1], ARGV[1])`,
	decode: (reply) => Number(reply),
})

describe('ForumRedisPlugin', () => {
	it('fails to start, and blocks its consumers, when a connection is unreachable', async () => {
		await using host = await createTestHost()
		const failure = await host.commitExpectFail((change) => {
			change.start(ForumRedisPlugin.nodeAddress(), {
				initialConfig: { connections: [connection('redis://127.0.0.1:1')] },
			})
			change.start(RedisConsumer.nodeAddress())
		})
		expect(failure.lifecycleReport.issues).toContainEqual(
			expect.objectContaining({
				plugin: parsePluginNodeAddress(ForumRedisPlugin.nodeAddress()),
				kind: 'start-failed',
			}),
		)
		expect(host.isRunning(RedisConsumer.nodeAddress())).toBe(false)
	})

	// Live check against the dev valkey (compose.dev.yaml); set FORUM_TEST_REDIS_URL to enable.
	const liveUrl = process.env.FORUM_TEST_REDIS_URL
	it.skipIf(!liveUrl)('serves owner-bound connections and revokes them on stop', async () => {
		await using host = await createTestHost()
		await host.commit((change) => {
			change.start(ForumRedisPlugin.nodeAddress(), {
				initialConfig: { connections: [connection(liveUrl!)] },
			})
			change.start(RedisConsumer.nodeAddress())
		})
		const { redis } = host.require(RedisConsumer.nodeAddress())
		expect(redis.connectionIds()).toEqual(['session'])

		const session = redis.connection('session')
		expect(await session.client.ping()).toBe('PONG')
		const key = `forum:test:${crypto.randomUUID()}`
		try {
			expect(await session.scripts.run(Increment, { keys: [key], arguments: ['2'] })).toBe(2)
			expect(await session.scripts.use(Increment)({ keys: [key], arguments: ['3'] })).toBe(5)
		} finally {
			await session.client.del(key)
		}

		await host.stop(ForumRedisPlugin.nodeAddress())
		// Core's generation gate revokes the captured handle before the provider's own owner check.
		expect(() => session.client).toThrow('Plugin owner stopped')
		expect(host.isRunning(RedisConsumer.nodeAddress())).toBe(false)
	})

	it.skipIf(!liveUrl)('publishes connection status and ping action in Workbench', async () => {
		await using host = await createTestHost({
			workbench: true,
			services: [elysia()],
		})
		await host.commit((change) => {
			change.start(ForumRedisPlugin.nodeAddress(), {
				initialConfig: { connections: [connection(liveUrl!)] },
			})
		})

		using opened = await host.workbench.open({
			target: ForumRedisPlugin.nodeAddress(),
			entry: RedisWorkbench.redis,
			location: '/forum/redis',
			principal: { provider: 'local', subject: 'local' },
		})
		expect(await opened.root.subscribeDto(() => {})).toMatchObject({ ok: true })
		expect(await opened.root.loadDto()).toMatchObject({
			ok: true,
			data: {
				status: {
					count: 1,
					connections: [{ id: 'session', database: 0, state: 'ready' }],
				},
			},
		})
		await expect(opened.root.runDto('ping')).resolves.toMatchObject({
			action: { ok: true },
		})
	})
})

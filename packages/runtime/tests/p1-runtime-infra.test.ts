import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { definePlugin, pluginSchema, type PluginLogger } from '@pluxum/sdk'
import { text } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
	ConfigRevisionConflictError,
	createLocalLruCache,
	createPgliteRuntimeDatabase,
	createPluginOutboundHttp,
	fetchPublicHttp,
	loadOrCreateKeyringFile,
	MigrationChecksumMismatchError,
	parseRedisConnectionsEnv,
	PgConfigStore,
	PgSecretStore,
	PluxumRuntime,
	publicHttpUrl,
	runPluginMigrations,
	RuntimeCacheManager,
	RuntimeRatesManager,
	RuntimeRedisManager,
	RuntimeStorageManager,
	RuntimeWorkersManager,
} from '../src/index.ts'
import { createTestRuntime } from '../src/testing/index.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(resolve(tmpdir(), prefix))
	tempDirs.push(dir)
	return dir
}

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('P1 @pluxum/runtime infrastructure and testing harness', () => {
	it('runs schema-qualified plugin migrations and detects checksum tampering', async () => {
		const db = await createPgliteRuntimeDatabase()
		try {
			const sql1 = `CREATE TABLE "items" ("id" text PRIMARY KEY NOT NULL);`
			const applied1 = await runPluginMigrations(db, 'alpha', [
				{ filename: '0000_init.sql', sql: sql1 },
			])
			expect(applied1).toEqual(['0000_init.sql'])

			const appliedAgain = await runPluginMigrations(db, 'alpha', [
				{ filename: '0000_init.sql', sql: sql1 },
			])
			expect(appliedAgain).toEqual([])

			await expect(
				runPluginMigrations(db, 'alpha', [
					{ filename: '0000_init.sql', sql: `${sql1} -- tampered` },
				]),
			).rejects.toThrow(MigrationChecksumMismatchError)

			const check = await db.execute(
				`SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema = 'plugin_alpha'`,
			)
			expect(check.rows.map((r) => r.table_name)).toContain('items')
		} finally {
			await db.close()
		}
	})

	it('persists config with optimistic revision locking and rolls back failed onConfigChange', async () => {
		const db = await createPgliteRuntimeDatabase()
		try {
			const store = new PgConfigStore(db)
			const r1 = await store.set('demo', { limit: 10 }, 0)
			expect(r1.revision).toBe(1)

			await expect(store.set('demo', { limit: 20 }, 0)).rejects.toThrow(ConfigRevisionConflictError)
			const r2 = await store.set('demo', { limit: 20 }, 1)
			expect(r2.revision).toBe(2)

			const Cfg = z.object({ mode: z.enum(['ok', 'bad']).default('ok') })
			class RollbackPlugin extends definePlugin({ id: 'rb', config: Cfg }) {
				setup(): void {
					this.ctx.onConfigChange((next) => {
						if (next.mode === 'bad') {
							throw new Error('cannot switch to bad mode')
						}
					})
				}
			}

			const runtime = new PluxumRuntime({ db, configStore: store })
			runtime.registerBuiltIn(RollbackPlugin, { config: { mode: 'ok' } })
			await runtime.startAll()

			await expect(runtime.updateConfig('rb', { mode: 'bad' })).rejects.toThrow(
				'cannot switch to bad mode',
			)
			expect(await store.get('rb')).toBeNull()

			await runtime.updateConfig('rb', { mode: 'ok' })
			const persisted = await store.get('rb')
			expect(persisted?.value).toEqual({ mode: 'ok' })
			await runtime.close()
		} finally {
			await db.close()
		}
	})

	it('loads/creates keyring files (0600), persists JWE secrets, and clears cache on stop', async () => {
		const dir = await makeTempDir('pluxum-keyring-')
		const keyringPath = resolve(dir, 'keyring.json')
		const keyring1 = await loadOrCreateKeyringFile(keyringPath)
		const keyring2 = await loadOrCreateKeyringFile(keyringPath)
		expect(keyring2.currentKid).toBe(keyring1.currentKid)
		const fileStat = await stat(keyringPath)
		expect(fileStat.mode & 0o777).toBe(0o600)

		const db = await createPgliteRuntimeDatabase()
		try {
			const secretStore = new PgSecretStore(db, keyring2)
			const runtime = new PluxumRuntime({ db, keyring: keyring2, secretStore })

			let capturedSecrets:
				| { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> }
				| undefined
			class SecretPlugin extends definePlugin({ id: 'sec' }) {
				setup(): void {
					capturedSecrets = this.ctx.secrets
				}
			}
			runtime.registerBuiltIn(SecretPlugin)
			await runtime.startAll()

			await capturedSecrets?.set('api-key', 'super-secret')
			expect(await capturedSecrets?.get('api-key')).toBe('super-secret')

			const rawRows = await db.execute(
				`SELECT "jwe", "kid" FROM "pluxum"."secrets" WHERE "plugin_id" = 'sec' AND "secret_key" = 'api-key'`,
			)
			expect(String(rawRows.rows[0]?.jwe)).not.toContain('super-secret')
			expect(rawRows.rows[0]?.kid).toBe(keyring2.currentKid)

			await runtime.stop('sec')
			await runtime.start('sec')
			expect(await capturedSecrets?.get('api-key')).toBe('super-secret')
			await runtime.close()
		} finally {
			await db.close()
		}
	})

	it('isolates plugin cache namespaces and provides bounded sync LRU cache', async () => {
		const cacheMgr = new RuntimeCacheManager()
		const a = cacheMgr.forPlugin('alpha')
		const b = cacheMgr.forPlugin('beta')

		await a.set('k', { v: 1 })
		await b.set('k', { v: 2 })
		await a.clear()
		expect(await a.get('k')).toBeUndefined()
		expect(await b.get('k')).toEqual({ v: 2 })

		await a.set('exp', 'soon', 30)
		expect(await a.get('exp')).toBe('soon')
		await new Promise((r) => setTimeout(r, 60))
		expect(await a.get('exp')).toBeUndefined()

		const lru = createLocalLruCache<{ html: string }>(2)
		lru.set('1', { html: 'a' })
		lru.set('2', { html: 'b' })
		lru.get('1')
		lru.set('3', { html: 'c' })
		expect(lru.get('2')).toBeUndefined()
		expect(lru.get('1')).toEqual({ html: 'a' })
		expect(lru.get('3')).toEqual({ html: 'c' })
	})

	it('enforces sliding-window-counter rate limits and window rollover', async () => {
		const ratesMgr = new RuntimeRatesManager()
		const rates = ratesMgr.forPlugin('auth')

		const r1 = await rates.consume('login:u1', 2, 120)
		const r2 = await rates.consume('login:u1', 2, 120)
		const r3 = await rates.consume('login:u1', 2, 120)
		expect(r1.allowed).toBe(true)
		expect(r1.remaining).toBe(1)
		expect(r2.allowed).toBe(true)
		expect(r2.remaining).toBe(0)
		expect(r3.allowed).toBe(false)
		expect(r3.retryAfterMs).toBeGreaterThan(0)

		await new Promise((r) => setTimeout(r, r3.retryAfterMs + 80))
		const r4 = await rates.consume('login:u1', 2, 120)
		expect(r4.allowed).toBe(true)
	})

	it('stores objects atomically in local storage and isolates plugins', async () => {
		const dir = await makeTempDir('pluxum-storage-')
		const storageMgr = new RuntimeStorageManager({ type: 'local', rootDir: dir })
		const a = storageMgr.forPlugin('alpha')
		const b = storageMgr.forPlugin('beta')

		await a.put('logo.png', new Uint8Array([1, 2, 3, 4]), { contentType: 'image/png' })
		expect(await a.exists('logo.png')).toBe(true)
		expect(await b.exists('logo.png')).toBe(false)

		const obj = await a.get('logo.png')
		expect(obj?.contentType).toBe('image/png')
		expect([...(obj?.body ?? [])]).toEqual([1, 2, 3, 4])

		await a.delete('logo.png')
		expect(await a.exists('logo.png')).toBe(false)
		expect(await a.get('logo.png')).toBeNull()
	})

	it('runs jobs/memoryEvery and cancels them when plugin stops, plus tinypool workers', async () => {
		const workerDir = await makeTempDir('pluxum-worker-')
		const workerFile = resolve(workerDir, 'worker.mjs')
		await writeFile(
			workerFile,
			`export function double({ args }) { return Number(args[0]) * 2 }\n`,
			'utf8',
		)
		const workers = new RuntimeWorkersManager({ filename: workerFile, maxThreads: 1 })
		const runtime = new PluxumRuntime({ workers })

		let memoryTicks = 0
		const receivedPayloads: unknown[] = []
		let workerResult = 0

		class JobsPlugin extends definePlugin({ id: 'jobs-demo' }) {
			async setup(): Promise<void> {
				this.ctx.jobs.memoryEvery('30ms', 'tick', () => {
					memoryTicks += 1
				})
				await this.ctx.jobs.work('mail', (payload) => {
					receivedPayloads.push(payload)
				})
				await this.ctx.jobs.enqueue('mail', { to: 'a@b.test' })
				workerResult = await this.ctx.workers.run<number>('double', 21)
			}
		}

		runtime.registerBuiltIn(JobsPlugin)
		await runtime.startAll()
		await new Promise((r) => setTimeout(r, 90))
		expect(memoryTicks).toBeGreaterThanOrEqual(1)
		expect(receivedPayloads).toEqual([{ to: 'a@b.test' }])
		expect(workerResult).toBe(42)

		await runtime.stop('jobs-demo')
		const ticksAtStop = memoryTicks
		await new Promise((r) => setTimeout(r, 80))
		expect(memoryTicks).toBe(ticksAtStop)
		await runtime.close()
	})

	it('blocks SSRF URLs and warns on undeclared outbound hosts', async () => {
		expect(publicHttpUrl('http://127.0.0.1:8080/a')).toBe(false)
		expect(publicHttpUrl('http://10.0.0.1/a')).toBe(false)
		expect(publicHttpUrl('http://169.254.169.254/latest/meta-data')).toBe(false)
		expect(publicHttpUrl('http://[::1]/a')).toBe(false)
		expect(publicHttpUrl('https://user:pass@example.com/')).toBe(false)
		expect(publicHttpUrl('https://example.com/ok')).toBe(true)

		await expect(fetchPublicHttp('http://127.0.0.1/secret')).rejects.toThrow('Refused')

		const warnings: string[] = []
		const logger: PluginLogger = {
			debug() {},
			info() {},
			warn(msg) {
				warnings.push(msg)
			},
			error() {},
			child() {
				return logger
			},
		}
		const http = createPluginOutboundHttp('ext', ['allowed.example'], logger)
		await expect(http.fetch('http://127.0.0.1/test')).rejects.toThrow('Refused')
		expect(warnings).toHaveLength(1)
	})

	it('dispatches longest-prefix ingress mounts and runs createTestRuntime end-to-end', async () => {
		const notesSchema = pluginSchema('notes')
		const notes = notesSchema.table('notes', {
			id: text('id').primaryKey(),
			body: text('body').notNull(),
		})
		const tables = { notes }

		class NotesPlugin extends definePlugin({
			id: 'notes',
			inject: ['ingress'],
			database: tables,
		}) {
			async setup(): Promise<void> {
				await this.ctx.db.insert(notes).values({ id: 'n1', body: 'hello p1' })

				const rootApi = new Hono().basePath('/api/forum')
				rootApi.get('/ping', (c) => c.json({ scope: 'forum' }))

				const subApi = new Hono().basePath('/api/forum/accounts')
				subApi.get('/ping', async (c) => {
					const rows = await this.ctx.db.select().from(notes)
					return c.json({ scope: 'accounts', count: rows.length })
				})

				const d1 = this.ingress.mount('/api/forum', rootApi)
				const d2 = this.ingress.mount('/api/forum/accounts', subApi)
				this.ctx.onDispose(() => {
					d2()
					d1()
				})
			}
		}

		await using harness = await createTestRuntime()
		harness.register(NotesPlugin, {
			migrations: [
				{
					filename: '0000_init.sql',
					sql: `CREATE TABLE "notes" ("id" text PRIMARY KEY NOT NULL, "body" text NOT NULL);`,
				},
			],
		})
		await harness.runtime.startAll()

		const r1 = await harness.request('/api/forum/ping')
		expect(r1.status).toBe(200)
		expect(await r1.json()).toEqual({ scope: 'forum' })

		const r2 = await harness.request('/api/forum/accounts/ping')
		expect(r2.status).toBe(200)
		expect(await r2.json()).toEqual({ scope: 'accounts', count: 1 })
	})

	const liveRedisUrl = process.env.FORUM_TEST_REDIS_URL
	describe.skipIf(!liveRedisUrl)('live Valkey / Redis integration', () => {
		it('executes Lua scripts and Redis-backed cache & rate limiting', async () => {
			const configs = liveRedisUrl
				? [
						{ id: 'default', url: liveRedisUrl, database: 0 },
						{ id: 'cache', url: liveRedisUrl, database: 1 },
						{ id: 'rates', url: liveRedisUrl, database: 2 },
					]
				: parseRedisConnectionsEnv(undefined)

			const redis = new RuntimeRedisManager(configs)
			await redis.connect()
			try {
				expect(await redis.ping('default')).toBeGreaterThanOrEqual(0)

				const rates = new RuntimeRatesManager({ redis, onRedisError: 'throw' }).forPlugin(
					'live-test',
				)
				const key = `k-${Date.now()}`
				expect((await rates.consume(key, 1, 5_000)).allowed).toBe(true)
				expect((await rates.consume(key, 1, 5_000)).allowed).toBe(false)

				const cache = new RuntimeCacheManager({ redis }).forPlugin('live-test')
				await cache.set('hello', { ok: true }, 5_000)
				expect(await cache.get('hello')).toEqual({ ok: true })
				await cache.clear()
				expect(await cache.get('hello')).toBeUndefined()
			} finally {
				await redis.close()
			}
		})
	})
})

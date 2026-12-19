import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { definePlugin, pluginSchema, type PluginLogger, type PluginRedis } from '@pluxum/sdk'
import { text } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
	ConfigRevisionConflictError,
	createPgliteRuntimeDatabase,
	createPluginOutboundHttp,
	fetchPublicHttp,
	loadOrCreateKeyringFile,
	NOOP_REDIS_MANAGER,
	MigrationChecksumMismatchError,
	MigrationMissingError,
	parseRedisConnectionsEnv,
	PgConfigStore,
	PgSecretStore,
	PluxumRuntime,
	publicHttpUrl,
	type RedisManagerLike,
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
	it('runs schema-qualified plugin migrations and detects tampered or vanished files', async () => {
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

			const init = { filename: '0000_init.sql', sql: sql1 }
			const next = { filename: '0001_next.sql', sql: `ALTER TABLE "items" ADD "body" text;` }
			await runPluginMigrations(db, 'alpha', [init, next])
			// A hole in the history, a renamed file and an empty directory all fail.
			await expect(runPluginMigrations(db, 'alpha', [next])).rejects.toThrow(MigrationMissingError)
			await expect(
				runPluginMigrations(db, 'alpha', [init, { ...next, filename: '0001_renamed.sql' }]),
			).rejects.toThrow(MigrationMissingError)
			await expect(runPluginMigrations(db, 'alpha', [])).rejects.toThrow(MigrationMissingError)
			// Rolling back to the release before `0001` only warns.
			const warnings: string[] = []
			await runPluginMigrations(db, 'alpha', [init], (message) => warnings.push(message))
			expect(warnings).toEqual([expect.stringContaining('0001_next.sql')])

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

			const Cfg = z.object({ mode: z.enum(['ok', 'fine', 'bad']).default('ok') })
			const seen: unknown[] = []
			class RollbackPlugin extends definePlugin({ id: 'rb', config: Cfg }) {
				setup(): void {
					this.ctx.onConfigChange(async (next) => {
						seen.push([next.mode, (await store.get('rb'))?.value])
					})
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

			await runtime.updateConfig('rb', { mode: 'fine' })
			await expect(runtime.updateConfig('rb', { mode: 'bad' })).rejects.toThrow(
				'cannot switch to bad mode',
			)
			// Listeners run on a stored value; the failed one is undone in the store and in them.
			expect(seen).toEqual([
				['fine', { mode: 'fine' }],
				['bad', { mode: 'bad' }],
				['fine', { mode: 'fine' }],
			])
			expect(await store.get('rb')).toEqual({ value: { mode: 'fine' }, revision: 3 })

			// A stale revision conflicts before any listener runs.
			await expect(
				runtime.updateConfig('rb', { mode: 'ok' }, { expectedRevision: 1 }),
			).rejects.toThrow(ConfigRevisionConflictError)
			expect(seen).toHaveLength(3)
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

	it('isolates plugin cache namespaces and expires entries', async () => {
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

	it('runs a worker task with the default thread limit', async () => {
		const workerDir = await makeTempDir('pluxum-worker-default-')
		const workerFile = resolve(workerDir, 'worker.mjs')
		await writeFile(workerFile, `export function triple({ args }) { return Number(args[0]) * 3 }\n`)
		const workers = new RuntimeWorkersManager({ entries: { demo: workerFile } })
		try {
			await expect(workers.forPlugin('demo').run('triple', 7)).resolves.toBe(21)
		} finally {
			await workers.close()
		}
	})

	it('runs jobs/memoryEvery and cancels them when plugin stops, plus tinypool workers', async () => {
		const workerDir = await makeTempDir('pluxum-worker-')
		const workerFile = resolve(workerDir, 'worker.mjs')
		await writeFile(
			workerFile,
			`export function double({ args }) { return Number(args[0]) * 2 }\n`,
			'utf8',
		)
		const otherFile = resolve(workerDir, 'other.mjs')
		await writeFile(otherFile, `export function double() { return 'other' }`)
		const workers = new RuntimeWorkersManager({
			entries: { 'jobs-demo': workerFile, other: otherFile },
			maxThreads: 1,
		})
		await expect(workers.forPlugin('missing').run('double')).rejects.toThrow('No worker registered')
		await expect(workers.forPlugin('other').run('double')).resolves.toBe('other')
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

	it('mounts fixed ingress scopes only, one owner each, and runs createTestRuntime end-to-end', async () => {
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

				const forum = new Hono().basePath('/api/forum')
				forum.get('/notes', async (c) => c.json(await this.ctx.db.select().from(notes)))
				this.ctx.onDispose(this.ingress.mount('forum', forum))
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

		const other = { fetch: () => new Response('hijacked') }
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what an untyped plugin could pass
		const root = '/' as 'forum'
		expect(() => harness.ingress.mount(root, other)).toThrow('Unknown ingress scope')
		expect(() => harness.ingress.mount('forum', other)).toThrow('already mounted')
		const response = await harness.request('/api/forum/notes')
		expect(await response.json()).toEqual([{ id: 'n1', body: 'hello p1' }])
		expect((await harness.request('/anything')).status).toBe(404)
	})

	it('namespaces Redis keys per plugin unless the host grants raw keys', async () => {
		const keys: string[] = []
		const redis: RedisManagerLike = {
			...NOOP_REDIS_MANAGER,
			evalScript: async (script, input) => {
				keys.push(...input.keys)
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the reply is unused
				return script.decode?.(null) as never
			},
		}
		const script = { name: 't', source: 'return 1', numberOfKeys: 1 }
		const touch = async (handle: PluginRedis | undefined) =>
			handle?.evalScript(script, { keys: ['forum:sess:x'], args: [] })

		class Plain extends definePlugin({ id: 'plain' }) {
			async setup(): Promise<void> {
				expect(this.ctx.rawRedis).toBeUndefined()
				await touch(this.ctx.redis)
			}
		}
		class Legacy extends definePlugin({ id: 'legacy' }) {
			async setup(): Promise<void> {
				await touch(this.ctx.rawRedis)
			}
		}
		await using harness = await createTestRuntime({ redis })
		harness.register(Plain)
		harness.register(Legacy, { rawRedisKeys: true })
		await harness.runtime.startAll()

		expect(harness.runtime.getState('plain')?.error).toBeUndefined()
		expect(keys).toEqual(['pluxum:plugin:plain:forum:sess:x', 'forum:sess:x'])
	})

	// Databases 13–15 are for live tests; 0–2 of the same Valkey belong to the running forum.
	const liveRedisUrl = process.env.FORUM_TEST_REDIS_URL
	describe.skipIf(!liveRedisUrl)('live Valkey / Redis integration', () => {
		it('executes Lua scripts and Redis-backed cache & rate limiting', async () => {
			const configs = liveRedisUrl
				? [
						{ id: 'default', url: liveRedisUrl, database: 13 },
						{ id: 'cache', url: liveRedisUrl, database: 14 },
						{ id: 'rates', url: liveRedisUrl, database: 15 },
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

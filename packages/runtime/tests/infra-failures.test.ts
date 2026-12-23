// oxlint-disable typescript/no-unsafe-type-assertion -- partial fakes of pg-boss, Redis and the database
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { Pool } from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPgliteRuntimeDatabase, createPgRuntimeDatabase } from '../src/db/driver.ts'
import { RuntimeCacheManager } from '../src/infra/cache.ts'
import { RuntimeJobsManager } from '../src/infra/jobs.ts'
import type { RedisManagerLike } from '../src/infra/redis.ts'
import { PluxumRuntime } from '../src/lifecycle/container.ts'
import { readPluginManifest } from '../src/loader/manifest.ts'
import { scanDestructiveSql } from '../src/migrate/sql-safety.ts'
import { createRuntimeLogger } from '../src/observability/logger.ts'
import { createKeyring, generateSecretKeyPair } from '../src/secrets/jwe.ts'
import { PgSecretStore } from '../src/secrets/store.ts'

interface FakeBoss {
	work: { readonly mock: { readonly calls: Array<[string, unknown]> } }
	send: { readonly mock: { readonly calls: Array<[string, unknown]> } }
}

const boss = vi.hoisted(() => ({ startFailures: 0, instance: undefined as unknown }))

vi.mock('pg-boss', () => ({
	PgBoss: class {
		constructor() {
			boss.instance = this
		}
		on() {}
		async start() {
			if (boss.startFailures > 0) {
				boss.startFailures -= 1
				throw new Error('database is away')
			}
		}
		createQueue = vi.fn<() => Promise<void>>(async () => {})
		work = vi.fn<(queue: string, handler: unknown) => Promise<string>>(async () => 'worker-1')
		send = vi.fn<(queue: string, data: unknown) => Promise<string>>(async () => 'job-1')
		schedule = vi.fn<() => Promise<void>>(async () => {})
		unschedule = vi.fn<() => Promise<void>>(async () => {})
		offWork = vi.fn<() => Promise<void>>(async () => {})
		stop = vi.fn<() => Promise<void>>(async () => {})
	},
}))

const tempDirs: string[] = []

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function capturingLogger() {
	const lines: string[] = []
	return { lines, logger: createRuntimeLogger({ write: (line) => void lines.push(line) }) }
}

describe('PostgreSQL pool', () => {
	it('outlives a lost connection, idle or in use', async () => {
		const pool = new Pool()
		const errors: Error[] = []
		createPgRuntimeDatabase(pool, { onError: (error) => errors.push(error) })
		const client = new (await import('node:events')).EventEmitter()
		pool.emit('connect', client as never)

		const lost = new Error('terminating connection due to administrator command')
		expect(() => pool.emit('error', lost, client as never)).not.toThrow()
		expect(() => client.emit('error', lost)).not.toThrow()
		expect(errors).toEqual([lost])
		await pool.end()
	})
})

const quiet = () => {}

function jobsManager(error = vi.fn<(message: string, context: unknown) => void>()) {
	return new RuntimeJobsManager({
		db: { kind: 'pg', connectionString: 'postgres://unused' } as never,
		logger: { error, warn: quiet, info: quiet, debug: quiet } as never,
	})
}

describe('pg-boss jobs', () => {
	it('starts the queue again after a failed first start', async () => {
		boss.startFailures = 1
		const jobs = jobsManager().forPlugin('demo')

		await expect(jobs.every('5m', 'tick', () => {})).rejects.toThrow('database is away')
		await expect(jobs.every('5m', 'tick', () => {})).resolves.toBeUndefined()
	})

	it('logs a failing job and still fails it', async () => {
		const logged = vi.fn<(message: string, context: unknown) => void>()
		const jobs = jobsManager(logged).forPlugin('demo')
		await jobs.every('5m', 'tick', () => {
			throw new Error('boom')
		})

		const run = (boss.instance as FakeBoss).work.mock.calls[0]?.[1] as () => Promise<void>

		await expect(run()).rejects.toThrow('boom')
		expect(logged).toHaveBeenCalledWith('Job "demo.tick" failed', expect.anything())
	})

	it('hands a queued payload over as it was given', async () => {
		const jobs = jobsManager().forPlugin('demo')
		const received: unknown[] = []
		await jobs.work('mail', (payload) => void received.push(payload))
		const payloads = [{ payload: 1 }, { to: 'a' }, 5]
		for (const payload of payloads) {
			// oxlint-disable-next-line no-await-in-loop -- queued in order
			await jobs.enqueue('mail', payload)
		}

		const fake = boss.instance as FakeBoss
		const run = fake.work.mock.calls[0]?.[1] as (jobs: unknown[]) => Promise<void>
		await run(fake.send.mock.calls.map((call) => ({ data: structuredClone(call[1]) })))

		expect(received).toEqual(payloads)
	})
})

describe('logged errors', () => {
	it('leave SQL parameter values out, also below a wrapping error', () => {
		const { lines, logger } = capturingLogger()
		const failed = new DrizzleQueryError(
			'select * from "users" where "email" = $1',
			['someone@example.com\nsecond line'],
			new Error('connection refused'),
		)

		logger.error({ error: failed }, 'query failed')
		logger.error({ error: new Error(`setup: ${failed.message}`, { cause: failed }) }, 'wrapped')
		logger.error(failed)

		const out = lines.join('')
		expect(out).not.toContain('someone@example.com')
		expect(out).not.toContain('second line')
		expect(out).toContain('Failed query: select * from')
		expect(out).toContain('connection refused')
	})

	it('report a failing cache at most once a minute', async () => {
		const { lines, logger } = capturingLogger()
		const broken = {
			getClient: () => ({
				isOpen: true,
				get: async () => {
					throw new Error('redis is away')
				},
			}),
		} as unknown as RedisManagerLike
		const cache = new RuntimeCacheManager({ redis: broken, logger }).forPlugin('demo')

		await expect(cache.get('a')).resolves.toBeUndefined()
		await expect(cache.get('b')).resolves.toBeUndefined()

		expect(lines).toHaveLength(1)
		expect(lines[0]).toContain('Cache operation failed')
	})
})

async function keyringOf(kid: string) {
	return createKeyring([await generateSecretKeyPair(kid)], kid)
}

describe('host-owned names and keys', () => {
	it.each(['storage', 'plugin-safety'])('refuses a plugin called %s', async (id) => {
		const dir = await mkdtemp(resolve(tmpdir(), 'pluxum-reserved-'))
		tempDirs.push(dir)
		await writeFile(
			resolve(dir, 'package.json'),
			JSON.stringify({ name: `pluxum-plugin-${id}`, version: '1.0.0', pluxum: { id } }),
		)

		await expect(readPluginManifest(dir)).rejects.toThrow('is reserved by the host')
	})

	it('does not start with a keyring that opens none of the stored secrets', async () => {
		const db = await createPgliteRuntimeDatabase()
		const original = await keyringOf('k-original')
		const { logger } = capturingLogger()
		await new PgSecretStore(db, original).set('auth', 'oidc-client-secret', 'value')

		const lost = new PluxumRuntime({ db, keyring: await keyringOf('k-new'), logger })
		await expect(lost.startAll()).rejects.toThrow('Restore the keyring file')
		const restored = new PluxumRuntime({ db, keyring: original, logger })
		await expect(restored.startAll()).resolves.toBeUndefined()
		await restored.close()
		await db.close()
	})
})

function kinds(sql: string) {
	return scanDestructiveSql(sql).map((finding) => finding.kind)
}

describe('destructive SQL scan', () => {
	it('is not fooled by writing that the runner reads differently', () => {
		expect(
			kinds('CREATE TABLE a(id int); --> statement-breakpoint DROP TABLE plugin_core.posts;'),
		).toEqual(['drop-table'])
		expect(kinds('DO $$ BEGIN DROP TABLE plugin_core.posts; END $$;')).toEqual(['other'])
		expect(kinds('SELECT 1 AS a$x$; DROP TABLE t; SELECT 1 AS b$x$;')).toEqual(['drop-table'])
		expect(kinds("UPDATE plugin_core.users SET role = 'admin';")).toEqual(['update'])
		expect(kinds('INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET v = 2;')).toEqual([
			'update',
		])
		expect(kinds('DROP VIEW v CASCADE; DROP TYPE t CASCADE; DROP OWNED BY someone;')).toEqual([
			'other',
			'other',
			'other',
		])
	})

	it('asks about statements and ALTER TABLE actions it does not know', () => {
		expect(
			kinds(
				'CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$ DELETE FROM t $$; SELECT f(); GRANT ALL ON t TO public;',
			),
		).toEqual(['other', 'other', 'other'])
		expect(kinds('ALTER TABLE t SET SCHEMA public;')).toEqual(['other'])
		expect(kinds('ALTER TABLE t ADD COLUMN a numeric(10, 2), DISABLE TRIGGER ALL;')).toEqual([
			'other',
		])
	})

	it('lets the migrations in this repository through', async () => {
		const plugins = resolve(import.meta.dirname, '../../../plugins')
		const perPlugin = await Promise.all(
			(await readdir(plugins)).map(async (plugin) => {
				const dir = resolve(plugins, plugin, 'migrations')
				const files = await readdir(dir, { recursive: true }).catch(() => [])
				return files.map((file) => resolve(dir, file))
			}),
		)
		const baselines = perPlugin.flat().filter((file) => file.endsWith('0000_baseline.sql'))
		expect(baselines.length).toBeGreaterThan(10)

		const flagged = await Promise.all(
			baselines.map(async (file) => ({
				file,
				findings: scanDestructiveSql(await readFile(file, 'utf8')),
			})),
		)
		expect(flagged.filter(({ findings }) => findings.length > 0)).toEqual([])
	})
})

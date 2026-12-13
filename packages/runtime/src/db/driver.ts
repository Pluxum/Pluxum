import { AsyncLocalStorage } from 'node:async_hooks'
import type { PGlite } from '@electric-sql/pglite'
import type { PluginDatabase } from '@pluxum/sdk'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { Pool, type PoolClient } from 'pg'

export interface SqlResult {
	readonly rows: readonly Record<string, unknown>[]
}

export interface SqlExecutor {
	execute(text: string, params?: readonly unknown[]): Promise<SqlResult>
}

export interface RuntimeDatabase {
	readonly kind: 'pg' | 'pglite'
	readonly connectionString?: string
	readonly pool?: Pool
	readonly pglite?: PGlite
	execute(text: string, params?: readonly unknown[]): Promise<SqlResult>
	withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>
	withAdvisoryLock<T>(lockName: string, fn: (session: SqlExecutor) => Promise<T>): Promise<T>
	drizzle<TSchema extends Record<string, unknown>>(schema: TSchema): PluginDatabase<TSchema>
	close(): Promise<void>
}

function toRecordRows(rows: readonly unknown[]): readonly Record<string, unknown>[] {
	return rows.map((row) =>
		typeof row === 'object' && row !== null ? Object.fromEntries(Object.entries(row)) : {},
	)
}

function execOn(client: Pick<PoolClient, 'query'>): SqlExecutor {
	return {
		async execute(text, params) {
			const res = await client.query(text, params ? [...params] : undefined)
			return { rows: toRecordRows(res.rows) }
		},
	}
}

async function runTx<T>(client: PoolClient, fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
	const exec = execOn(client)
	await client.query('BEGIN')
	try {
		const value = await fn(exec)
		await client.query('COMMIT')
		return value
	} catch (error) {
		await client.query('ROLLBACK').catch(() => {})
		throw error
	}
}

export function createPgRuntimeDatabase(
	poolOrConnectionString: string | Pool,
	options: Readonly<{ ownsPool?: boolean }> = {},
): RuntimeDatabase {
	const pool =
		typeof poolOrConnectionString === 'string'
			? new Pool({ connectionString: poolOrConnectionString })
			: poolOrConnectionString
	const ownsPool = options.ownsPool ?? typeof poolOrConnectionString === 'string'
	const connectionString =
		typeof poolOrConnectionString === 'string' ? poolOrConnectionString : undefined
	const lockDepth = new AsyncLocalStorage<number>()

	return {
		kind: 'pg',
		connectionString,
		pool,
		async execute(text, params) {
			return execOn(pool).execute(text, params)
		},
		async withTransaction(fn) {
			const client = await pool.connect()
			try {
				return await runTx(client, fn)
			} finally {
				client.release()
			}
		},
		async withAdvisoryLock(lockName, fn) {
			const depth = lockDepth.getStore() ?? 0
			if (depth > 0) {
				// Re-entrant advisory lock on the same call chain: run with a single connection.
				const client = await pool.connect()
				try {
					return await fn(execOn(client))
				} finally {
					client.release()
				}
			}
			const client = await pool.connect()
			try {
				await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [lockName])
				try {
					return await lockDepth.run(depth + 1, () => fn(execOn(client)))
				} finally {
					await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockName]).catch(() => {})
				}
			} finally {
				client.release()
			}
		},
		drizzle<TSchema extends Record<string, unknown>>(schema: TSchema): PluginDatabase<TSchema> {
			return drizzlePg(pool, { schema })
		},
		async close() {
			if (ownsPool) {
				await pool.end()
			}
		},
	}
}

export async function createPgliteRuntimeDatabase(
	instance?: PGlite,
	options: Readonly<{ ownsClient?: boolean }> = {},
): Promise<RuntimeDatabase> {
	let client = instance
	let ownsClient = options.ownsClient ?? false
	if (!client) {
		const mod = await import('@electric-sql/pglite')
		client = new mod.PGlite()
		ownsClient = options.ownsClient ?? true
	}

	// PGlite uses a single embedded connection; serialize tx/lock scopes to avoid overlapping BEGINs.
	let txQueue: Promise<void> = Promise.resolve()
	const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
		const run = txQueue.then(fn, fn)
		txQueue = run.then(
			() => undefined,
			() => undefined,
		)
		return run
	}

	const exec: SqlExecutor = {
		async execute(text, params) {
			const res = await client.query(text, params ? [...params] : undefined)
			return { rows: toRecordRows(res.rows) }
		},
	}

	return {
		kind: 'pglite',
		pglite: client,
		execute(text, params) {
			return serialize(() => exec.execute(text, params))
		},
		withTransaction(fn) {
			return serialize(async () => {
				await exec.execute('BEGIN')
				try {
					const value = await fn(exec)
					await exec.execute('COMMIT')
					return value
				} catch (error) {
					await exec.execute('ROLLBACK').catch(() => {})
					throw error
				}
			})
		},
		withAdvisoryLock(_lockName, fn) {
			return serialize(() => fn(exec))
		},
		drizzle<TSchema extends Record<string, unknown>>(schema: TSchema): PluginDatabase<TSchema> {
			return drizzlePglite(client, { schema })
		},
		async close() {
			if (ownsClient) {
				await client.close()
			}
		},
	}
}

const initializedDbs = new WeakSet<RuntimeDatabase>()

/** Ensures the runtime's own `pluxum` system schema and tables exist. */
export async function ensureRuntimeSystemSchema(db: RuntimeDatabase): Promise<void> {
	if (initializedDbs.has(db)) return
	await db.withAdvisoryLock('pluxum:system-schema', async (exec) => {
		if (initializedDbs.has(db)) return
		await exec.execute(`CREATE SCHEMA IF NOT EXISTS "pluxum"`)
		await exec.execute(`
			CREATE TABLE IF NOT EXISTS "pluxum"."plugins" (
				"id" text PRIMARY KEY NOT NULL,
				"version" text NOT NULL,
				"source" text NOT NULL,
				"enabled" boolean DEFAULT true NOT NULL,
				"status" text DEFAULT 'registered' NOT NULL,
				"error" text,
				"updated_at" timestamp with time zone DEFAULT now() NOT NULL
			)
		`)
		await exec.execute(`
			CREATE TABLE IF NOT EXISTS "pluxum"."plugin_versions" (
				"plugin_id" text NOT NULL,
				"version" text NOT NULL,
				"integrity" text,
				"manifest" jsonb NOT NULL,
				"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
				"active" boolean DEFAULT false NOT NULL,
				PRIMARY KEY ("plugin_id", "version")
			)
		`)
		await exec.execute(`
			CREATE TABLE IF NOT EXISTS "pluxum"."config" (
				"plugin_id" text PRIMARY KEY NOT NULL,
				"value" jsonb DEFAULT '{}'::jsonb NOT NULL,
				"revision" integer DEFAULT 1 NOT NULL,
				"updated_at" timestamp with time zone DEFAULT now() NOT NULL
			)
		`)
		await exec.execute(`
			CREATE TABLE IF NOT EXISTS "pluxum"."secrets" (
				"plugin_id" text NOT NULL,
				"secret_key" text NOT NULL,
				"jwe" text NOT NULL,
				"kid" text NOT NULL,
				"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
				PRIMARY KEY ("plugin_id", "secret_key")
			)
		`)
		await exec.execute(`
			CREATE TABLE IF NOT EXISTS "pluxum"."migrations" (
				"plugin_id" text NOT NULL,
				"filename" text NOT NULL,
				"sha256" text NOT NULL,
				"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
				PRIMARY KEY ("plugin_id", "filename")
			)
		`)
		await exec.execute(`
			CREATE TABLE IF NOT EXISTS "pluxum"."audit_log" (
				"id" uuid PRIMARY KEY NOT NULL,
				"actor_id" text,
				"action" text NOT NULL,
				"target_type" text NOT NULL,
				"target_id" text NOT NULL,
				"detail" jsonb,
				"created_at" timestamp with time zone DEFAULT now() NOT NULL
			)
		`)
		initializedDbs.add(db)
	})
}

import type { PGlite } from '@electric-sql/pglite'
import type { PluginDatabase } from '@pluxum/sdk'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { Pool } from 'pg'
import { runSequential } from '../internal.ts'
import { createRuntimeLogger } from '../observability/logger.ts'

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

interface DriverResult {
	readonly rows: readonly unknown[]
}

function execOn(client: {
	query(text: string, params?: unknown[]): Promise<DriverResult | readonly DriverResult[]>
}): SqlExecutor {
	return {
		async execute(text, params) {
			const res = await client.query(text, params ? [...params] : undefined)
			// Text with several statements is answered with one result per statement.
			const last = 'rows' in res ? res : res.at(-1)
			return { rows: toRecordRows(last?.rows ?? []) }
		},
	}
}

/**
 * 64-bit advisory lock key derived from the lock name. `hashtextextended` (PG >= 11, also
 * available in PGlite) makes accidental collisions between distinct lock names far less likely
 * than the 32-bit `hashtext`.
 */
const ADVISORY_LOCK_KEY_SQL = 'hashtextextended($1, 0)'

export async function runTx<T>(exec: SqlExecutor, fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
	await exec.execute('BEGIN')
	try {
		const value = await fn(exec)
		await exec.execute('COMMIT')
		return value
	} catch (error) {
		await exec.execute('ROLLBACK').catch(() => {})
		throw error
	}
}

/**
 * A lost connection is an `error` event, and one nobody listens for ends the process. Idle clients
 * report through the pool; one in use also fails its query.
 */
function surviveLostConnections(pool: Pool, onError: (error: Error) => void): void {
	pool.on('error', onError)
	pool.on('connect', (client) => {
		client.on('error', () => {})
	})
}

export function createPgRuntimeDatabase(
	poolOrConnectionString: string | Pool,
	options: Readonly<{ ownsPool?: boolean; onError?: (error: Error) => void }> = {},
): RuntimeDatabase {
	const pool =
		typeof poolOrConnectionString === 'string'
			? new Pool({ connectionString: poolOrConnectionString })
			: poolOrConnectionString
	const ownsPool = options.ownsPool ?? typeof poolOrConnectionString === 'string'
	const connectionString =
		typeof poolOrConnectionString === 'string' ? poolOrConnectionString : undefined

	const logger = options.onError ? undefined : createRuntimeLogger()
	surviveLostConnections(
		pool,
		options.onError ?? ((error) => logger?.error({ error }, 'PostgreSQL connection lost')),
	)

	const poolExec = execOn(pool)

	return {
		kind: 'pg',
		connectionString,
		pool,
		execute(text, params) {
			return poolExec.execute(text, params)
		},
		async withTransaction(fn) {
			const client = await pool.connect()
			try {
				return await runTx(execOn(client), fn)
			} finally {
				client.release()
			}
		},
		async withAdvisoryLock(lockName, fn) {
			const client = await pool.connect()
			// A session that may still hold the lock must be destroyed, never returned to the pool.
			let releaseError: Error | undefined
			let acquired = false
			try {
				await client.query(`SELECT pg_advisory_lock(${ADVISORY_LOCK_KEY_SQL})`, [lockName])
				acquired = true
				try {
					return await fn(execOn(client))
				} finally {
					try {
						const res = await client.query(
							`SELECT pg_advisory_unlock(${ADVISORY_LOCK_KEY_SQL}) AS "unlocked"`,
							[lockName],
						)
						if (res.rows[0]?.unlocked !== true) {
							releaseError = new Error(`Advisory lock "${lockName}" was not held at unlock`)
						}
					} catch (error) {
						releaseError =
							error instanceof Error ? error : new Error(`Advisory unlock failed: ${String(error)}`)
					}
				}
			} catch (error) {
				// If acquisition itself failed, whether the server granted the lock is unknown:
				// discard the session to be safe. Errors from `fn` keep `releaseError` as set above.
				if (!acquired) {
					releaseError ??= error instanceof Error ? error : new Error(String(error))
				}
				throw error
			} finally {
				client.release(releaseError)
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

	const embedded = client
	// PGlite's `query` takes one statement only; `exec` takes any number, like `pg` without parameters.
	const exec = execOn({
		query: (text, params) => (params ? embedded.query(text, params) : embedded.exec(text)),
	})

	return {
		kind: 'pglite',
		pglite: client,
		execute(text, params) {
			return serialize(() => exec.execute(text, params))
		},
		withTransaction(fn) {
			return serialize(() => runTx(exec, fn))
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

const SYSTEM_SCHEMA_DDL = [
	`CREATE SCHEMA IF NOT EXISTS "pluxum"`,
	`CREATE TABLE IF NOT EXISTS "pluxum"."plugins" (
		"id" text PRIMARY KEY NOT NULL,
		"version" text NOT NULL,
		"source" text NOT NULL,
		"enabled" boolean DEFAULT true NOT NULL,
		"status" text DEFAULT 'registered' NOT NULL,
		"error" text,
		"updated_at" timestamp with time zone DEFAULT now() NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS "pluxum"."plugin_versions" (
		"plugin_id" text NOT NULL,
		"version" text NOT NULL,
		"integrity" text,
		"manifest" jsonb NOT NULL,
		"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
		"active" boolean DEFAULT false NOT NULL,
		PRIMARY KEY ("plugin_id", "version")
	)`,
	`ALTER TABLE "pluxum"."plugin_versions" ADD COLUMN IF NOT EXISTS "origin" jsonb`,
	`CREATE TABLE IF NOT EXISTS "pluxum"."config" (
		"plugin_id" text PRIMARY KEY NOT NULL,
		"value" jsonb DEFAULT '{}'::jsonb NOT NULL,
		"revision" integer DEFAULT 1 NOT NULL,
		"updated_at" timestamp with time zone DEFAULT now() NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS "pluxum"."secrets" (
		"plugin_id" text NOT NULL,
		"secret_key" text NOT NULL,
		"jwe" text NOT NULL,
		"kid" text NOT NULL,
		"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
		PRIMARY KEY ("plugin_id", "secret_key")
	)`,
	`CREATE TABLE IF NOT EXISTS "pluxum"."migrations" (
		"plugin_id" text NOT NULL,
		"filename" text NOT NULL,
		"sha256" text NOT NULL,
		"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
		PRIMARY KEY ("plugin_id", "filename")
	)`,
	`CREATE TABLE IF NOT EXISTS "pluxum"."audit_log" (
		"id" uuid PRIMARY KEY NOT NULL,
		"actor_id" text,
		"action" text NOT NULL,
		"target_type" text NOT NULL,
		"target_id" text NOT NULL,
		"detail" jsonb,
		"created_at" timestamp with time zone DEFAULT now() NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS "audit_log_created_at_id_idx" ON "pluxum"."audit_log" ("created_at" DESC, "id" DESC)`,
	`CREATE INDEX IF NOT EXISTS "audit_log_action_idx" ON "pluxum"."audit_log" ("action")`,
	`CREATE INDEX IF NOT EXISTS "audit_log_actor_id_idx" ON "pluxum"."audit_log" ("actor_id")`,
	`CREATE INDEX IF NOT EXISTS "audit_log_target_idx" ON "pluxum"."audit_log" ("target_type", "target_id")`,
	// At most one active version per plugin. Databases created before this index may hold
	// several active rows: keep the one matching "plugins"."version" (else the newest) first.
	`DO $$
	BEGIN
		IF to_regclass('"pluxum"."plugin_versions_one_active_idx"') IS NULL THEN
			WITH "ranked" AS (
				SELECT v."plugin_id", v."version",
					row_number() OVER (
						PARTITION BY v."plugin_id"
						ORDER BY (v."version" = p."version") DESC NULLS LAST, v."installed_at" DESC, v."version" DESC
					) AS "rn"
				FROM "pluxum"."plugin_versions" v
				LEFT JOIN "pluxum"."plugins" p ON p."id" = v."plugin_id"
				WHERE v."active" = true
			)
			UPDATE "pluxum"."plugin_versions" t SET "active" = false
			FROM "ranked" r
			WHERE t."plugin_id" = r."plugin_id" AND t."version" = r."version" AND r."rn" > 1;
			CREATE UNIQUE INDEX "plugin_versions_one_active_idx"
				ON "pluxum"."plugin_versions" ("plugin_id") WHERE "active" = true;
		END IF;
	END $$`,
	// NOT VALID: enforced for new rows without failing on orphans left by older releases.
	`DO $$
	BEGIN
		IF NOT EXISTS (
			SELECT 1 FROM pg_constraint
			WHERE conname = 'plugin_versions_plugin_id_fkey'
				AND conrelid = '"pluxum"."plugin_versions"'::regclass
		) THEN
			ALTER TABLE "pluxum"."plugin_versions"
				ADD CONSTRAINT "plugin_versions_plugin_id_fkey"
				FOREIGN KEY ("plugin_id") REFERENCES "pluxum"."plugins" ("id")
				ON DELETE CASCADE NOT VALID;
		END IF;
	END $$`,
] as const

/** Ensures the runtime's own `pluxum` system schema and tables exist. */
export async function ensureRuntimeSystemSchema(db: RuntimeDatabase): Promise<void> {
	if (initializedDbs.has(db)) return
	await db.withAdvisoryLock('pluxum:system-schema', async (exec) => {
		if (initializedDbs.has(db)) return
		await runSequential(SYSTEM_SCHEMA_DDL, async (sql) => {
			await exec.execute(sql)
		})
		initializedDbs.add(db)
	})
}

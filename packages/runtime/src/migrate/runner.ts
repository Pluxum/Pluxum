import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pluginSchemaName } from '@pluxum/sdk'
import { ensureRuntimeSystemSchema, type RuntimeDatabase } from '../db/driver.ts'
import { sha256Hex } from './sql-safety.ts'

export interface MigrationScript {
	readonly filename: string
	readonly sql: string
}

export type MigrationSource = string | readonly MigrationScript[]

async function runSequential<T>(
	items: readonly T[],
	fn: (item: T) => Promise<void>,
): Promise<void> {
	await items.reduce<Promise<void>>(
		(chain, item) =>
			chain.then(async () => {
				await fn(item)
				return undefined
			}),
		Promise.resolve(),
	)
}

export class MigrationChecksumMismatchError extends Error {
	readonly pluginId: string
	readonly filename: string
	readonly expectedSha256: string
	readonly actualSha256: string

	constructor(pluginId: string, filename: string, expectedSha256: string, actualSha256: string) {
		super(
			`Migration checksum mismatch for plugin "${pluginId}" file "${filename}": expected ${expectedSha256}, got ${actualSha256}`,
		)
		this.name = 'MigrationChecksumMismatchError'
		this.pluginId = pluginId
		this.filename = filename
		this.expectedSha256 = expectedSha256
		this.actualSha256 = actualSha256
	}
}

export async function readMigrationsFromDir(migrationsDir: string): Promise<MigrationScript[]> {
	const dir = resolve(migrationsDir)
	let files: string[]
	try {
		files = (await readdir(dir)).filter((name) => name.endsWith('.sql')).toSorted()
	} catch (error) {
		const code =
			typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
		if (code === 'ENOENT') return []
		throw error
	}
	return Promise.all(
		files.map(async (filename) => ({
			filename,
			sql: await readFile(resolve(dir, filename), 'utf8'),
		})),
	)
}

function splitMigrationStatements(sql: string): string[] {
	return sql
		.split('--> statement-breakpoint')
		.map((part) => part.trim())
		.filter((part) => part.length > 0)
}

function quoteIdent(ident: string): string {
	return `"${ident.replaceAll('"', '""')}"`
}

/**
 * Applies pending migrations for a plugin inside `plugin_<id>`:
 * - acquires an advisory lock (`pluxum:migrate:<pluginId>`),
 * - verifies SHA-256 hashes of already-applied migrations,
 * - runs each unapplied migration in its own transaction and records it in `pluxum.migrations`.
 */
export async function runPluginMigrations(
	db: RuntimeDatabase,
	pluginId: string,
	source: MigrationSource,
): Promise<readonly string[]> {
	const schemaName = pluginSchemaName(pluginId)
	const scripts =
		typeof source === 'string'
			? await readMigrationsFromDir(source)
			: [...source].toSorted((a, b) => a.filename.localeCompare(b.filename))

	if (scripts.length === 0) return []

	await ensureRuntimeSystemSchema(db)

	return db.withAdvisoryLock(`pluxum:migrate:${pluginId}`, async (session) => {
		await session.execute(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schemaName)}`)

		const appliedRes = await session.execute(
			`SELECT "filename", "sha256" FROM "pluxum"."migrations" WHERE "plugin_id" = $1`,
			[pluginId],
		)
		const appliedMap = new Map<string, string>()
		for (const row of appliedRes.rows) {
			const filename = typeof row.filename === 'string' ? row.filename : undefined
			const sha256 = typeof row.sha256 === 'string' ? row.sha256 : undefined
			if (filename && sha256) appliedMap.set(filename, sha256)
		}

		const newlyApplied: string[] = []

		await runSequential(scripts, async (migration) => {
			const checksum = sha256Hex(migration.sql)
			const existing = appliedMap.get(migration.filename)
			if (existing !== undefined) {
				if (existing !== checksum) {
					throw new MigrationChecksumMismatchError(pluginId, migration.filename, existing, checksum)
				}
				return
			}

			const statements = splitMigrationStatements(migration.sql)
			await session.execute('BEGIN')
			try {
				await session.execute(`SET LOCAL search_path TO ${quoteIdent(schemaName)}, public`)
				await runSequential(statements, async (statement) => {
					await session.execute(statement)
				})
				await session.execute(
					`INSERT INTO "pluxum"."migrations" ("plugin_id", "filename", "sha256") VALUES ($1, $2, $3)`,
					[pluginId, migration.filename, checksum],
				)
				await session.execute('COMMIT')
			} catch (error) {
				await session.execute('ROLLBACK').catch(() => {})
				throw error
			}
			newlyApplied.push(migration.filename)
		})

		return newlyApplied
	})
}

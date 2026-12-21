import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pluginSchemaName } from '@pluxum/sdk'
import {
	ensureRuntimeSystemSchema,
	runTx,
	type RuntimeDatabase,
	type SqlExecutor,
} from '../db/driver.ts'
import { isEnoent, runSequential } from '../internal.ts'
import { sha256Hex } from './sql-safety.ts'

export interface MigrationScript {
	readonly filename: string
	readonly sql: string
}

export type MigrationSource = string | readonly MigrationScript[]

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

export class MigrationMissingError extends Error {
	readonly pluginId: string
	readonly filenames: readonly string[]

	constructor(pluginId: string, filenames: readonly string[]) {
		super(
			`Applied migration(s) of plugin "${pluginId}" are missing from disk: ${filenames.join(', ')}`,
		)
		this.name = 'MigrationMissingError'
		this.pluginId = pluginId
		this.filenames = filenames
	}
}

/**
 * Deterministic UTF-16 code-unit ordering (locale-independent), shared by every migration
 * ordering decision so on-disk order, explicit script order, and rollback detection agree.
 */
function compareCodeUnits(a: string, b: string): number {
	if (a < b) return -1
	if (a > b) return 1
	return 0
}

/**
 * Throws when applied files have vanished. The one exception, reported instead, is an older release
 * rolled back to: it lacks only files newer than all it ships and has nothing left to apply.
 */
function checkMissingMigrations(
	pluginId: string,
	scripts: readonly MigrationScript[],
	applied: ReadonlyMap<string, string>,
	warn: (message: string) => void,
	allowEmptyRelease: boolean,
): void {
	const shipped = new Set(scripts.map((script) => script.filename))
	const missing = [...applied.keys()]
		.filter((filename) => !shipped.has(filename))
		.toSorted(compareCodeUnits)
	if (missing.length === 0) return
	const newest = scripts.at(-1)?.filename
	const rolledBack =
		newest === undefined
			? allowEmptyRelease
			: scripts.every((script) => applied.has(script.filename)) &&
				missing.every((filename) => filename > newest)
	const error = new MigrationMissingError(pluginId, missing)
	if (!rolledBack) throw error
	warn(`${error.message}; assuming a rollback to an older release`)
}

export async function readMigrationsFromDir(migrationsDir: string): Promise<MigrationScript[]> {
	const dir = resolve(migrationsDir)
	let files: string[]
	try {
		files = (await readdir(dir)).filter((name) => name.endsWith('.sql')).toSorted(compareCodeUnits)
	} catch (error) {
		if (isEnoent(error)) return []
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

export interface RunPluginMigrationsOptions {
	/**
	 * Accepts a release without any migration after a newer one applied some. Only for installed
	 * plugins, whose version directories never lose files; a built-in shipping none is a broken build.
	 */
	readonly allowEmptyRelease?: boolean
}

async function readAppliedMigrations(
	session: SqlExecutor,
	pluginId: string,
): Promise<Map<string, string>> {
	const res = await session.execute(
		`SELECT "filename", "sha256" FROM "pluxum"."migrations" WHERE "plugin_id" = $1`,
		[pluginId],
	)
	const applied = new Map<string, string>()
	for (const row of res.rows) {
		const filename = typeof row.filename === 'string' ? row.filename : undefined
		const sha256 = typeof row.sha256 === 'string' ? row.sha256 : undefined
		if (filename && sha256) applied.set(filename, sha256)
	}
	return applied
}

/** File names of the migrations already applied for a plugin, also one that is not installed now. */
export async function listAppliedMigrations(
	db: RuntimeDatabase,
	pluginId: string,
): Promise<readonly string[]> {
	await ensureRuntimeSystemSchema(db)
	return [...(await readAppliedMigrations(db, pluginId)).keys()]
}

/**
 * Applies pending migrations for a plugin inside `plugin_<id>`:
 * - acquires an advisory lock (`pluxum:migrate:<pluginId>`),
 * - verifies SHA-256 hashes of already-applied migrations and that none has vanished,
 * - runs each unapplied migration in its own transaction and records it in `pluxum.migrations`.
 */
export async function runPluginMigrations(
	db: RuntimeDatabase,
	pluginId: string,
	source: MigrationSource,
	warn: (message: string) => void = console.warn,
	options: RunPluginMigrationsOptions = {},
): Promise<readonly string[]> {
	const schemaName = pluginSchemaName(pluginId)
	const scripts =
		typeof source === 'string'
			? await readMigrationsFromDir(source)
			: [...source].toSorted((a, b) => compareCodeUnits(a.filename, b.filename))

	await ensureRuntimeSystemSchema(db)

	return db.withAdvisoryLock(`pluxum:migrate:${pluginId}`, async (session) => {
		const appliedMap = await readAppliedMigrations(session, pluginId)
		checkMissingMigrations(pluginId, scripts, appliedMap, warn, options.allowEmptyRelease ?? false)
		if (scripts.length === 0) return []
		await session.execute(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schemaName)}`)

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
			await runTx(session, async (tx) => {
				await tx.execute(`SET LOCAL search_path TO ${quoteIdent(schemaName)}, public`)
				await runSequential(statements, async (statement) => {
					await tx.execute(statement)
				})
				await tx.execute(
					`INSERT INTO "pluxum"."migrations" ("plugin_id", "filename", "sha256") VALUES ($1, $2, $3)`,
					[pluginId, migration.filename, checksum],
				)
			})
			newlyApplied.push(migration.filename)
		})

		return newlyApplied
	})
}

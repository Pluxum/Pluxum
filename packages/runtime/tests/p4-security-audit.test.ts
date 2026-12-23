import { mkdtemp, mkdir, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { CompactEncrypt, decodeProtectedHeader, importJWK } from 'jose'
import { Client, Pool } from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import {
	DEFAULT_AUDIT_LOG_LIMIT,
	MAX_AUDIT_LOG_LIMIT,
	MemoryAuditLogStore,
	PgAuditLogStore,
	serializeAuditLogCsv,
	serializeAuditLogJson,
} from '../src/audit/store.ts'
import {
	createPgliteRuntimeDatabase,
	createPgRuntimeDatabase,
	ensureRuntimeSystemSchema,
	type RuntimeDatabase,
	type SqlResult,
} from '../src/db/driver.ts'
import { createPluxumHttpApp, serveSafeFile } from '../src/http/index.ts'
import { PluxumRuntime } from '../src/lifecycle/container.ts'
import { filterPluginsForSafeMode, isSafeModeEnabled } from '../src/loader/safe-mode.ts'
import { readMigrationsFromDir, runPluginMigrations } from '../src/migrate/runner.ts'
import { scanDestructiveSql } from '../src/migrate/sql-safety.ts'
import {
	createKeyring,
	decryptSecret,
	encryptSecret,
	generateSecretKeyPair,
	SECRET_JWE_ENC,
} from '../src/secrets/jwe.ts'
import { loadOrCreateKeyringFile, MemorySecretStore, PgSecretStore } from '../src/secrets/store.ts'

const tempDirs: string[] = []

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

interface RecordedQuery {
	readonly text: string
	readonly params?: readonly unknown[]
}

function createMockRuntimeDatabase(handler: (query: RecordedQuery) => SqlResult): {
	readonly db: RuntimeDatabase
	readonly queries: RecordedQuery[]
} {
	const queries: RecordedQuery[] = []
	const execute = async (text: string, params?: readonly unknown[]): Promise<SqlResult> => {
		const recorded: RecordedQuery = { text, params }
		queries.push(recorded)
		return handler(recorded)
	}
	const db: RuntimeDatabase = {
		kind: 'pg',
		execute,
		async withTransaction(fn) {
			return fn({ execute })
		},
		async withAdvisoryLock(_lockName, fn) {
			return fn({ execute })
		},
		drizzle() {
			throw new Error('Not implemented in mock')
		},
		async close() {},
	}
	return { db, queries }
}

type FakeQueryResult = { readonly rows: readonly unknown[] }

/** Real `pg.Pool` whose clients are in-memory fakes; records queries and `release(err)` values. */
function createFakePool(unlock: () => Promise<FakeQueryResult>): {
	readonly pool: Pool
	readonly released: Array<Error | undefined>
	readonly texts: string[]
} {
	const released: Array<Error | undefined> = []
	const texts: string[] = []
	class FakeClient extends Client {
		constructor() {
			super()
			Reflect.set(this, 'connect', (callback?: (error: Error | null) => void) => {
				callback?.(null)
				return Promise.resolve()
			})
			Reflect.set(this, 'query', async (text: string): Promise<FakeQueryResult> => {
				texts.push(text)
				if (text.includes('pg_advisory_unlock')) return unlock()
				return { rows: [{}] }
			})
			Reflect.set(this, 'end', (callback?: () => void) => {
				callback?.()
				return Promise.resolve()
			})
		}
	}
	const pool = new Pool({ Client: FakeClient })
	pool.on('release', (error: Error | undefined) => {
		released.push(error ?? undefined)
	})
	return { pool, released, texts }
}

describe('scanDestructiveSql (P4 security)', () => {
	it('detects DROP INDEX, DELETE FROM, RENAME variants, and existing destructive kinds', () => {
		const sql = [
			'CREATE TABLE demo_items (id uuid PRIMARY KEY, old_name text);',
			'DROP INDEX IF EXISTS idx_demo_old;',
			'DROP INDEX CONCURRENTLY idx_demo_extra;',
			'DELETE FROM demo_items WHERE id IS NOT NULL;',
			'ALTER TABLE demo_items RENAME TO demo_records;',
			'ALTER TABLE demo_records RENAME COLUMN old_name TO name;',
			'ALTER TABLE demo_records RENAME name TO display_name;',
			'ALTER SCHEMA old_plugin RENAME TO new_plugin;',
			'ALTER INDEX old_idx RENAME TO new_idx;',
			'RENAME TABLE legacy_a TO legacy_b;',
			'ALTER TABLE demo_records DROP COLUMN display_name;',
			'ALTER TABLE demo_records ALTER COLUMN id TYPE text;',
			'TRUNCATE TABLE demo_records;',
			'DROP TABLE demo_records;',
			'DROP SCHEMA old_plugin CASCADE;',
		].join('\n')

		const findings = scanDestructiveSql(sql)
		expect(findings.map((f) => [f.kind, f.line])).toEqual([
			['drop-index', 2],
			['drop-index', 3],
			['delete', 4],
			['rename', 5],
			['rename', 6],
			['rename', 7],
			['rename', 8],
			['rename', 9],
			['rename', 10],
			['drop-column', 11],
			['alter-column-type', 12],
			['truncate', 13],
			['drop-table', 14],
			['drop-schema', 15],
		])
	})

	it('ignores destructive keywords in comments, nested block comments, quotes, and dollar-quoted strings', () => {
		const sql = `
			-- DROP INDEX idx_comment; DELETE FROM users; ALTER TABLE t RENAME TO t2;
			/* outer /* nested DROP TABLE t; */ DELETE FROM t; RENAME TO x; */
			INSERT INTO notes (body) VALUES ('DROP INDEX ''quoted''; DELETE FROM items;');
			SELECT $$ALTER TABLE foo RENAME TO bar; TRUNCATE foo;$$;
			SELECT $fn$DELETE FROM baz; DROP INDEX idx_baz;$fn$;
			CREATE TABLE children (
				id uuid PRIMARY KEY,
				parent_id uuid REFERENCES parents(id) ON DELETE CASCADE
			);
			ALTER TABLE children ADD COLUMN rename text;
			CREATE INDEX idx_children_rename ON children (rename);
		`

		expect(scanDestructiveSql(sql)).toEqual([])
	})

	it('does not let E-string backslash escapes or quoted identifiers hide destructive SQL', () => {
		const sql = [
			// `E'\''` is a one-quote literal; a naive scanner would keep the literal open to the end.
			"SELECT E'\\''; DROP TABLE victims; -- ';",
			"SELECT e'it\\'s fine; DELETE FROM nothing; \\\\';",
			'CREATE TABLE "it\'s" (id int); DROP TABLE hidden_by_ident; -- \'',
			"SELECT 'plain \\'; TRUNCATE plain_strings;",
		].join('\n')

		expect(scanDestructiveSql(sql).map((f) => [f.kind, f.line])).toEqual([
			['drop-table', 1],
			['drop-table', 3],
			['truncate', 4],
		])
	})

	it('flags ALTER TABLE ... DROP without COLUMN but not other DROP sub-commands', () => {
		const flagged = [
			'ALTER TABLE items DROP legacy_col;',
			'ALTER TABLE items DROP IF EXISTS legacy_col CASCADE;',
			'ALTER TABLE ONLY items ADD COLUMN x int, DROP "Legacy Col";',
		]
		for (const sql of flagged) {
			expect(scanDestructiveSql(sql).map((f) => f.kind)).toEqual(['drop-column'])
		}

		const notFlagged = [
			'ALTER TABLE items DROP CONSTRAINT items_pkey;',
			'ALTER TABLE items ALTER COLUMN name DROP DEFAULT;',
			'ALTER TABLE items ALTER COLUMN name DROP NOT NULL;',
			'ALTER TABLE items ALTER COLUMN id DROP IDENTITY IF EXISTS;',
			'ALTER TABLE items ALTER COLUMN total DROP EXPRESSION;',
			'CREATE INDEX items_drop_idx ON items (dropped_at);',
		]
		for (const sql of notFlagged) {
			expect(scanDestructiveSql(sql)).toEqual([])
		}
		expect(scanDestructiveSql('DROP TRIGGER t ON items;')).toEqual([])
		expect(scanDestructiveSql('DROP POLICY p ON items;')).toEqual([])
	})
})

describe('migration ordering (P4 migrate)', () => {
	it('orders scripts by UTF-16 code units, consistently for dirs, arrays, and rollback detection', async () => {
		const dir = await mkdtemp(resolve(tmpdir(), 'pluxum-migration-order-'))
		tempDirs.push(dir)
		// localeCompare would order `a_init.sql` before `B_next.sql`; code units do the opposite.
		await writeFile(resolve(dir, 'a_init.sql'), 'CREATE TABLE a_tbl (id int);', 'utf8')
		await writeFile(resolve(dir, 'B_next.sql'), 'CREATE TABLE b_tbl (id int);', 'utf8')
		expect((await readMigrationsFromDir(dir)).map((m) => m.filename)).toEqual([
			'B_next.sql',
			'a_init.sql',
		])

		const db = await createPgliteRuntimeDatabase()
		try {
			const applied = await runPluginMigrations(db, 'order-demo', [
				{ filename: 'a_init.sql', sql: 'CREATE TABLE a_tbl (id int);' },
				{ filename: 'B_next.sql', sql: 'CREATE TABLE b_tbl (id int);' },
			])
			expect(applied).toEqual(['B_next.sql', 'a_init.sql'])

			// Rolling back to a release that only ships `B_next.sql` is detected as a rollback
			// because `a_init.sql` sorts after it in code-unit order.
			const warnings: string[] = []
			await runPluginMigrations(
				db,
				'order-demo',
				[{ filename: 'B_next.sql', sql: 'CREATE TABLE b_tbl (id int);' }],
				(message) => warnings.push(message),
			)
			expect(warnings).toHaveLength(1)
		} finally {
			await db.close()
		}
	})
})

describe('advisory locks and system schema (P4 db)', () => {
	it('runs text with several statements on both drivers', async () => {
		const pglite = await createPgliteRuntimeDatabase()
		try {
			await runPluginMigrations(pglite, 'multi', [
				{ filename: '0001.sql', sql: 'CREATE TABLE a (id int);\nINSERT INTO a VALUES (1), (2);' },
			])
			expect((await pglite.execute('SELECT 1 AS "x"; SELECT id FROM plugin_multi.a')).rows).toEqual(
				[{ id: 1 }, { id: 2 }],
			)
		} finally {
			await pglite.close()
		}

		const pool = new Pool()
		Reflect.set(pool, 'query', async () => [{ rows: [] }, { rows: [{ id: 3 }] }])
		const text = 'CREATE TABLE a (id int); SELECT 3 AS id'
		expect((await createPgRuntimeDatabase(pool).execute(text)).rows).toEqual([{ id: 3 }])
	})

	it('uses 64-bit lock keys and destroys the connection when unlock fails', async () => {
		const ok = createFakePool(async () => ({ rows: [{ unlocked: true }] }))
		const healthy = createPgRuntimeDatabase(ok.pool)
		expect(await healthy.withAdvisoryLock('lock-a', async () => 'done')).toBe('done')
		expect(ok.texts).toHaveLength(2)
		expect(ok.texts.every((text) => text.includes('hashtextextended($1, 0)'))).toBe(true)
		expect(ok.released).toEqual([undefined])

		const failing = createFakePool(async () => {
			throw new Error('connection reset')
		})
		const broken = createPgRuntimeDatabase(failing.pool)
		expect(await broken.withAdvisoryLock('lock-b', async () => 'still-ok')).toBe('still-ok')
		expect(failing.released).toHaveLength(1)
		expect(failing.released[0]).toBeInstanceOf(Error)

		const notHeld = createFakePool(async () => ({ rows: [{ unlocked: false }] }))
		await createPgRuntimeDatabase(notHeld.pool).withAdvisoryLock('lock-c', async () => undefined)
		expect(notHeld.released[0]).toBeInstanceOf(Error)

		// A failure inside `fn` with a successful unlock keeps the connection reusable.
		const fnFails = createFakePool(async () => ({ rows: [{ unlocked: true }] }))
		await expect(
			createPgRuntimeDatabase(fnFails.pool).withAdvisoryLock('lock-d', async () => {
				throw new Error('fn failed')
			}),
		).rejects.toThrow('fn failed')
		expect(fnFails.released).toEqual([undefined])
	})

	it('creates audit_log indexes and supports hashtextextended advisory locks in PGlite', async () => {
		const db = await createPgliteRuntimeDatabase()
		try {
			await ensureRuntimeSystemSchema(db)
			const res = await db.execute(
				`SELECT indexname FROM pg_indexes WHERE schemaname = 'pluxum' AND tablename = 'audit_log' ORDER BY indexname`,
			)
			expect(res.rows.map((row) => row.indexname)).toEqual(
				expect.arrayContaining([
					'audit_log_action_idx',
					'audit_log_actor_id_idx',
					'audit_log_created_at_id_idx',
					'audit_log_target_idx',
				]),
			)
			const lock = await db.execute(
				`SELECT pg_advisory_lock(hashtextextended($1, 0)), pg_advisory_unlock(hashtextextended($1, 0)) AS "unlocked"`,
				['pluxum:test'],
			)
			expect(lock.rows[0]?.unlocked).toBe(true)
		} finally {
			await db.close()
		}
	})
})

describe('MemoryAuditLogStore and serializers (P4 audit)', () => {
	it('records entries with generated ids and filters/paginates newest first', async () => {
		const store = new MemoryAuditLogStore()
		const t1 = new Date('2026-12-01T10:00:00.000Z')
		const t2 = new Date('2026-12-02T10:00:00.000Z')
		const t3 = new Date('2026-12-03T10:00:00.000Z')
		const t4 = new Date('2026-12-03T10:00:00.000Z')

		const inputDetail = { version: '1.0.0', nested: { ok: true } }
		const e1 = await store.record({
			actorId: 'admin-1',
			action: 'plugin.install',
			targetType: 'plugin',
			targetId: 'alpha',
			detail: inputDetail,
			createdAt: t1,
		})
		// Mutating original input should not mutate stored record.
		inputDetail.version = 'mutated'

		await store.record({
			actorId: 'admin-2',
			action: 'plugin.disable',
			targetType: 'plugin',
			targetId: 'beta',
			createdAt: t2,
		})
		await store.record({
			id: '00000000-0000-4000-8000-000000000001',
			actorId: 'admin-1',
			action: 'config.update',
			targetType: 'config',
			targetId: 'alpha',
			createdAt: t3,
		})
		await store.record({
			id: '00000000-0000-4000-8000-000000000002',
			actorId: 'admin-1',
			action: 'plugin.enable',
			targetType: 'plugin',
			targetId: 'alpha',
			createdAt: t4,
		})

		expect(e1.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
		expect(e1.detail).toEqual({ version: '1.0.0', nested: { ok: true } })

		// Newest first with id DESC tie-breaker.
		const all = await store.list()
		expect(all.total).toBe(4)
		expect(all.limit).toBe(DEFAULT_AUDIT_LOG_LIMIT)
		expect(all.offset).toBe(0)
		expect(all.entries.map((entry) => entry.action)).toEqual([
			'plugin.enable',
			'config.update',
			'plugin.disable',
			'plugin.install',
		])

		// Exact action filter.
		const exact = await store.list({ action: 'plugin.install' })
		expect(exact.entries.map((entry) => entry.targetId)).toEqual(['alpha'])
		expect(exact.entries[0]?.detail).toEqual({ version: '1.0.0', nested: { ok: true } })

		// Prefix action filter via trailing '*'.
		const prefixed = await store.list({ action: 'plugin.*' })
		expect(prefixed.total).toBe(3)
		expect(prefixed.entries.map((entry) => entry.action)).toEqual([
			'plugin.enable',
			'plugin.disable',
			'plugin.install',
		])

		// Combined actorId, targetType, targetId, since, until filters.
		const combined = await store.list({
			actorId: 'admin-1',
			targetType: 'plugin',
			targetId: 'alpha',
			since: new Date('2026-12-02T00:00:00.000Z'),
			until: new Date('2026-12-04T00:00:00.000Z'),
		})
		expect(combined.total).toBe(1)
		expect(combined.entries[0]?.action).toBe('plugin.enable')

		// Pagination + limit bounds.
		const page = await store.list({ limit: 2, offset: 1 })
		expect(page.total).toBe(4)
		expect(page.limit).toBe(2)
		expect(page.offset).toBe(1)
		expect(page.entries.map((entry) => entry.action)).toEqual(['config.update', 'plugin.disable'])

		const clampedHigh = await store.list({ limit: 9999, offset: -5 })
		expect(clampedHigh.limit).toBe(MAX_AUDIT_LOG_LIMIT)
		expect(clampedHigh.offset).toBe(0)

		const clampedLow = await store.list({ limit: 0 })
		expect(clampedLow.limit).toBe(1)
	})

	it('serializes audit log entries to JSON and RFC 4180 CSV with formula safety', () => {
		const createdAt = new Date('2026-12-19T12:34:56.000Z')
		const entries = [
			{
				id: '11111111-1111-4111-8111-111111111111',
				actorId: 'user, "quoted"\nline2',
				action: '=SUM(A1:A2)',
				targetType: 'plugin',
				targetId: '+evil',
				detail: { note: 'hello, "world"\nnext' },
				createdAt,
			},
			{
				id: '22222222-2222-4222-8222-222222222222',
				actorId: null,
				action: 'safe.action',
				targetType: '@type',
				targetId: '-id',
				detail: null,
				createdAt,
			},
		]

		const json: unknown = JSON.parse(serializeAuditLogJson(entries))
		expect(json).toHaveLength(2)
		expect(json).toMatchObject([
			{ createdAt: '2026-12-19T12:34:56.000Z' },
			{ actorId: null, detail: null },
		])

		const csv = serializeAuditLogCsv(entries)
		expect(csv.startsWith('id,actor_id,action,target_type,target_id,detail,created_at\r\n')).toBe(
			true,
		)
		expect(csv.endsWith('\r\n')).toBe(true)
		expect(csv).toContain('"user, ""quoted""\nline2"')
		expect(csv).toContain("'=SUM(A1:A2)")
		expect(csv).toContain("'+evil")
		expect(csv).toContain("'@type")
		expect(csv).toContain("'-id")
		expect(csv).toContain('"{""note"":""hello, \\""world\\""\\nnext""}"')
		expect(csv).toContain(',,2026-12-19T12:34:56.000Z\r\n')
	})
})

describe('PgAuditLogStore (P4 audit)', () => {
	it('issues parameterized INSERT, COUNT, and SELECT queries matching pluxum.audit_log schema', async () => {
		const fixedDate = new Date('2026-12-19T08:00:00.000Z')
		const fixedId = '33333333-3333-4333-8333-333333333333'
		const { db, queries } = createMockRuntimeDatabase((query) => {
			if (query.text.startsWith('INSERT INTO "pluxum"."audit_log"')) {
				return {
					rows: [
						{
							id: fixedId,
							actor_id: 'admin-1',
							action: 'plugin.install',
							target_type: 'plugin',
							target_id: 'demo',
							detail: { version: '2.0.0' },
							created_at: fixedDate.toISOString(),
						},
					],
				}
			}
			if (query.text.startsWith('SELECT COUNT(*)')) {
				return { rows: [{ total: 1 }] }
			}
			if (query.text.startsWith('SELECT "id", "actor_id"')) {
				return {
					rows: [
						{
							id: fixedId,
							actor_id: 'admin-1',
							action: 'plugin.install',
							target_type: 'plugin',
							target_id: 'demo',
							detail: { version: '2.0.0' },
							created_at: fixedDate.toISOString(),
						},
					],
				}
			}
			return { rows: [] }
		})

		const store = new PgAuditLogStore(db)
		const recorded = await store.record({
			id: fixedId,
			actorId: 'admin-1',
			action: 'plugin.install',
			targetType: 'plugin',
			targetId: 'demo',
			detail: { version: '2.0.0' },
			createdAt: fixedDate,
		})

		expect(recorded).toEqual({
			id: fixedId,
			actorId: 'admin-1',
			action: 'plugin.install',
			targetType: 'plugin',
			targetId: 'demo',
			detail: { version: '2.0.0' },
			createdAt: fixedDate,
		})

		const insertQuery = queries.find((q) => q.text.startsWith('INSERT INTO "pluxum"."audit_log"'))
		expect(insertQuery?.text).toContain('$1::uuid')
		expect(insertQuery?.text).toContain('$6::jsonb')
		expect(insertQuery?.text).toContain('$7::timestamptz')
		expect(insertQuery?.params).toEqual([
			fixedId,
			'admin-1',
			'plugin.install',
			'plugin',
			'demo',
			'{"version":"2.0.0"}',
			fixedDate.toISOString(),
		])

		const since = new Date('2026-12-01T00:00:00.000Z')
		const until = new Date('2026-12-31T23:59:59.000Z')
		const page = await store.list({
			actorId: 'admin-1',
			action: 'plugin_100%.*',
			targetType: 'plugin',
			targetId: 'demo',
			since,
			until,
			limit: 10,
			offset: 5,
		})

		expect(page.total).toBe(1)
		expect(page.limit).toBe(10)
		expect(page.offset).toBe(5)
		expect(page.entries).toHaveLength(1)

		const countQuery = queries.find((q) => q.text.startsWith('SELECT COUNT(*)'))
		expect(countQuery?.text).toContain('"actor_id" = $1')
		expect(countQuery?.text).toContain(`"action" LIKE $2 ESCAPE '\\'`)
		expect(countQuery?.text).toContain('"target_type" = $3')
		expect(countQuery?.text).toContain('"target_id" = $4')
		expect(countQuery?.text).toContain('"created_at" >= $5::timestamptz')
		expect(countQuery?.text).toContain('"created_at" <= $6::timestamptz')
		expect(countQuery?.params).toEqual([
			'admin-1',
			'plugin\\_100\\%.%',
			'plugin',
			'demo',
			since.toISOString(),
			until.toISOString(),
		])

		const selectQuery = queries.find((q) => q.text.startsWith('SELECT "id", "actor_id"'))
		expect(selectQuery?.text).toContain('ORDER BY "created_at" DESC, "id" DESC')
		expect(selectQuery?.text).toContain('LIMIT $7 OFFSET $8')
		expect(selectQuery?.params).toEqual([
			'admin-1',
			'plugin\\_100\\%.%',
			'plugin',
			'demo',
			since.toISOString(),
			until.toISOString(),
			10,
			5,
		])
	})
})

describe('secret JWE hardening (P4 secrets)', () => {
	const scope = { pluginId: 'demo', secretKey: 'api-token' }

	it('pins JWE algorithms on decrypt', async () => {
		const pair = await generateSecretKeyPair('k1')
		const keyring = createKeyring([pair], 'k1')
		const good = await encryptSecret(pair.publicJwk, 'k1', scope, 'hunter2')
		expect(await decryptSecret(keyring, scope, good)).toBe('hunter2')

		// Same key, but direct ECDH-ES key agreement instead of ECDH-ES+A256KW.
		const directKey = await importJWK(pair.publicJwk, 'ECDH-ES')
		const direct = await new CompactEncrypt(new TextEncoder().encode('hunter2'))
			.setProtectedHeader({ alg: 'ECDH-ES', enc: SECRET_JWE_ENC, kid: 'k1', ...scope })
			.encrypt(directKey)
		await expect(decryptSecret(keyring, scope, direct)).rejects.toThrow(/not allowed/)
	})

	it('validates setEncrypted input against the keyring before storing it', async () => {
		const k1 = await generateSecretKeyPair('k1')
		const keyring = createKeyring([k1], 'k1')
		const store = new MemorySecretStore(keyring)
		const jwe = await encryptSecret(k1.publicJwk, 'k1', scope, 'hunter2')

		await store.setEncrypted('demo', 'api-token', jwe, 'k1')
		expect(await store.get('demo', 'api-token')).toBe('hunter2')

		await expect(store.setEncrypted('demo', 'api-token', jwe, 'k9')).rejects.toThrow(/unknown/)
		await expect(store.setEncrypted('demo', 'other-key', jwe, 'k1')).rejects.toThrow(/scope/)
		await expect(store.setEncrypted('other', 'api-token', jwe, 'k1')).rejects.toThrow(/scope/)
		await expect(store.setEncrypted('demo', 'api-token', 'garbage', 'k1')).rejects.toThrow(
			/malformed/,
		)

		const k2 = await generateSecretKeyPair('k2')
		const twoKeys = new MemorySecretStore(createKeyring([k1, k2], 'k2'))
		await expect(twoKeys.setEncrypted('demo', 'api-token', jwe, 'k2')).rejects.toThrow(/kid/)

		// Flip one character of the ciphertext segment: the AES-GCM tag no longer verifies.
		const parts = jwe.split('.')
		const ciphertext = parts[3] ?? ''
		parts[3] = `${ciphertext[0] === 'A' ? 'B' : 'A'}${ciphertext.slice(1)}`
		await expect(store.setEncrypted('demo', 'api-token', parts.join('.'), 'k1')).rejects.toThrow(
			/decryption/,
		)

		const plainStore = new MemorySecretStore()
		await expect(plainStore.setEncrypted('demo', 'api-token', jwe, 'k1')).rejects.toThrow(/keyring/)
		// Rejected writes never replaced the stored value.
		expect(await store.get('demo', 'api-token')).toBe('hunter2')
	})

	it('rotateAll re-encrypts rows whose JWE header kid is stale even if the kid column is current', async () => {
		const k1 = await generateSecretKeyPair('k1')
		const k2 = await generateSecretKeyPair('k2')
		const db = await createPgliteRuntimeDatabase()
		try {
			const store = new PgSecretStore(db, createKeyring([k1], 'k1'))
			await store.set('demo', 'a', 'alpha')
			await store.set('demo', 'b', 'beta')
			// Simulate a row whose column says k2 while the JWE itself is still under k1.
			await db.execute(`UPDATE "pluxum"."secrets" SET "kid" = 'k2' WHERE "secret_key" = 'b'`)

			const next = createKeyring([k1, k2], 'k2')
			expect(await store.rotateAll(next)).toBe(2)
			const rows = await db.execute(
				`SELECT "secret_key", "jwe", "kid" FROM "pluxum"."secrets" ORDER BY "secret_key"`,
			)
			for (const row of rows.rows) {
				expect(row.kid).toBe('k2')
				expect(typeof row.jwe === 'string' ? decodeProtectedHeader(row.jwe).kid : null).toBe('k2')
			}
			const rotated = new PgSecretStore(db, createKeyring([k2], 'k2'))
			expect(await rotated.get('demo', 'a')).toBe('alpha')
			expect(await rotated.get('demo', 'b')).toBe('beta')
			expect(await store.rotateAll(next)).toBe(0)
		} finally {
			await db.close()
		}
	})

	it('creates the keyring file atomically with mode 0600 and no leftover temp files', async () => {
		const dir = await mkdtemp(resolve(tmpdir(), 'pluxum-keyring-'))
		tempDirs.push(dir)
		const file = resolve(dir, 'nested', 'keys.json')
		const [first, second] = await Promise.all([
			loadOrCreateKeyringFile(file),
			loadOrCreateKeyringFile(file),
		])
		const kid = first.currentKid
		// A random ID tells a replaced keyring apart from the one that was lost.
		expect(kid).toMatch(/^k-[0-9a-f]{8}$/)
		// Concurrent first boots agree on one keyring instead of the last writer silently winning.
		expect(second.keys[kid]?.publicJwk.x).toBe(first.keys[kid]?.publicJwk.x)
		expect((await stat(file)).mode & 0o777).toBe(0o600)
		expect(await readdir(resolve(dir, 'nested'))).toEqual(['keys.json'])
		expect((await loadOrCreateKeyringFile(file)).currentKid).toBe(kid)
	})
})

describe('PgAuditLogStore id validation (P4 audit)', () => {
	it('rejects a malformed caller-supplied id before touching the database', async () => {
		const { db, queries } = createMockRuntimeDatabase(() => ({ rows: [] }))
		const store = new PgAuditLogStore(db)
		await expect(
			store.record({
				id: 'not-a-uuid',
				action: 'x',
				targetType: 'plugin',
				targetId: 'demo',
			}),
		).rejects.toBeInstanceOf(TypeError)
		await expect(
			store.record({
				id: "33333333-3333-4333-8333-333333333333'; --",
				action: 'x',
				targetType: 'plugin',
				targetId: 'demo',
			}),
		).rejects.toBeInstanceOf(TypeError)
		expect(queries).toEqual([])

		const ok = await store.record({
			id: '33333333-3333-4333-8333-33333333ABCD',
			action: 'x',
			targetType: 'plugin',
			targetId: 'demo',
		})
		expect(ok.id).toBe('33333333-3333-4333-8333-33333333ABCD')
	})
})

describe('safe mode helpers (P4 safe-mode)', () => {
	it('parses PLUXUM_SAFE_MODE strictly', () => {
		expect(isSafeModeEnabled({})).toBe(false)
		expect(isSafeModeEnabled({ PLUXUM_SAFE_MODE: '' })).toBe(false)
		expect(isSafeModeEnabled({ PLUXUM_SAFE_MODE: '0' })).toBe(false)
		expect(isSafeModeEnabled({ PLUXUM_SAFE_MODE: 'false' })).toBe(false)
		expect(isSafeModeEnabled({ PLUXUM_SAFE_MODE: 'yes' })).toBe(false)
		expect(isSafeModeEnabled({ PLUXUM_SAFE_MODE: '1' })).toBe(true)
		expect(isSafeModeEnabled({ PLUXUM_SAFE_MODE: ' 1 ' })).toBe(true)
		expect(isSafeModeEnabled({ PLUXUM_SAFE_MODE: 'true' })).toBe(true)
		expect(isSafeModeEnabled({ PLUXUM_SAFE_MODE: ' TRUE ' })).toBe(true)
	})

	it('keeps only builtin plugins active when safe mode is enabled', () => {
		const plugins = [
			{ id: 'core', source: 'builtin' },
			{ id: 'implicit-builtin' },
			{ id: 'third-party', source: 'external' },
			{ id: 'uploaded', source: 'upload' },
		]

		const normal = filterPluginsForSafeMode(plugins, { PLUXUM_SAFE_MODE: '0' })
		expect(normal.safeMode).toBe(false)
		expect(normal.active).toEqual(plugins)
		expect(normal.skipped).toEqual([])

		const safe = filterPluginsForSafeMode(plugins, { PLUXUM_SAFE_MODE: '1' })
		expect(safe.safeMode).toBe(true)
		expect(safe.active.map((p) => p.id)).toEqual(['core', 'implicit-builtin'])
		expect(safe.skipped.map((p) => p.id)).toEqual(['third-party', 'uploaded'])
	})
})

describe('serveSafeFile & /plugin-assets symlink protection (P4 security)', () => {
	it('serves regular files and rejects file/directory symlinks inside and outside rootDir', async () => {
		const workspace = await mkdtemp(resolve(tmpdir(), 'pluxum-symlink-test-'))
		tempDirs.push(workspace)

		const rootDir = resolve(workspace, 'assets')
		const outsideDir = resolve(workspace, 'outside')
		await mkdir(resolve(rootDir, 'nested'), { recursive: true })
		await mkdir(outsideDir, { recursive: true })

		const normalFile = resolve(rootDir, 'app.js')
		const nestedFile = resolve(rootDir, 'nested', 'style.css')
		const outsideFile = resolve(outsideDir, 'secret.txt')
		await writeFile(normalFile, 'export const ok = true;\n', 'utf8')
		await writeFile(nestedFile, 'body { color: black; }\n', 'utf8')
		await writeFile(outsideFile, 'TOP SECRET\n', 'utf8')

		// File symlinks (pointing outside and inside rootDir) + dangling symlink.
		await symlink(outsideFile, resolve(rootDir, 'escape-file.txt'))
		await symlink(normalFile, resolve(rootDir, 'internal-link.js'))
		await symlink(resolve(rootDir, 'missing.txt'), resolve(rootDir, 'dangling.txt'))

		// Directory symlinks (pointing outside and inside rootDir).
		await symlink(outsideDir, resolve(rootDir, 'escape-dir'))
		await symlink(resolve(rootDir, 'nested'), resolve(rootDir, 'internal-dir'))

		// Regular files work normally via serveSafeFile.
		const okRoot = await serveSafeFile(rootDir, 'app.js', 'no-cache')
		expect(okRoot?.status).toBe(200)
		expect(await okRoot?.text()).toBe('export const ok = true;\n')

		const okNested = await serveSafeFile(rootDir, 'nested/style.css', 'no-cache')
		expect(okNested?.status).toBe(200)
		expect(await okNested?.text()).toBe('body { color: black; }\n')

		// All symlink paths are rejected.
		expect(await serveSafeFile(rootDir, 'escape-file.txt', 'no-cache')).toBeNull()
		expect(await serveSafeFile(rootDir, 'internal-link.js', 'no-cache')).toBeNull()
		expect(await serveSafeFile(rootDir, 'dangling.txt', 'no-cache')).toBeNull()
		expect(await serveSafeFile(rootDir, 'escape-dir/secret.txt', 'no-cache')).toBeNull()
		expect(await serveSafeFile(rootDir, 'internal-dir/style.css', 'no-cache')).toBeNull()

		// Also verify through the /plugin-assets/:mountId/* HTTP route.
		const runtime = new PluxumRuntime()
		const { app } = createPluxumHttpApp({
			runtime,
			pluginAssetDirs: new Map([['demo@1.0.0', rootDir]]),
		})

		expect((await app.request('/plugin-assets/demo@1.0.0/app.js')).status).toBe(200)
		expect((await app.request('/plugin-assets/demo@1.0.0/nested/style.css')).status).toBe(200)
		expect((await app.request('/plugin-assets/demo@1.0.0/escape-file.txt')).status).toBe(404)
		expect((await app.request('/plugin-assets/demo@1.0.0/internal-link.js')).status).toBe(404)
		expect((await app.request('/plugin-assets/demo@1.0.0/dangling.txt')).status).toBe(404)
		expect((await app.request('/plugin-assets/demo@1.0.0/escape-dir/secret.txt')).status).toBe(404)
		expect((await app.request('/plugin-assets/demo@1.0.0/internal-dir/style.css')).status).toBe(404)
		expect(
			(await app.request('/plugin-assets/demo@1.0.0/%2e%2e%2foutside/secret.txt')).status,
		).toBe(400)
	})
})

import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryAuditLogStore } from '../src/audit/store.ts'
import {
	createPgliteRuntimeDatabase,
	type RuntimeDatabase,
	type SqlExecutor,
	type SqlResult,
} from '../src/db/driver.ts'
import {
	DEFAULT_RESTART_SUGGESTED_THRESHOLD,
	PluginInstallError,
	PluginInstallerEngine,
	verifyIntegrityDigest,
} from '../src/installer/engine.ts'
import {
	MemoryPluginRegistryStore,
	PgPluginRegistryStore,
} from '../src/installer/registry-store.ts'
import { SudoManager, SudoRequiredError } from '../src/installer/sudo.ts'

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(resolve(tmpdir(), prefix))
	tempDirs.push(dir)
	return dir
}

function makeSri(algorithm: 'sha256' | 'sha384' | 'sha512' | 'md5' | 'sha1', data: Uint8Array) {
	return `${algorithm}-${createHash(algorithm).update(data).digest('base64')}`
}

interface FixtureOptions {
	readonly id?: string
	readonly version?: string
	readonly migrationSql?: string
	readonly migrationFilename?: string
	readonly withSymlink?: boolean
	readonly withHardlink?: boolean
}

async function createPluginFixture(options: FixtureOptions = {}): Promise<string> {
	const id = options.id ?? 'acme-demo'
	const version = options.version ?? '1.0.0'
	const dir = await createTempDir(`pluxum-engine-${id}-${version}-`)
	await mkdir(resolve(dir, 'dist'), { recursive: true })

	const pkgJson = {
		name: `@acme/${id}`,
		version,
		exports: { '.': { import: './dist/server.mjs' } },
		pluxum: {
			id,
			engine: '^2.0.0',
			title: { en: `Plugin ${id}` },
			capabilities: { database: true },
		},
	}
	await writeFile(resolve(dir, 'package.json'), JSON.stringify(pkgJson, null, 2), 'utf8')
	// Must never be imported or executed by stageReview.
	await writeFile(
		resolve(dir, 'dist/server.mjs'),
		"throw new Error('PLUGIN JS MUST NEVER BE EXECUTED DURING REVIEW')\n",
		'utf8',
	)

	if (options.migrationSql !== undefined) {
		await mkdir(resolve(dir, 'migrations'), { recursive: true })
		await writeFile(
			resolve(dir, 'migrations', options.migrationFilename ?? '0001_init.sql'),
			options.migrationSql,
			'utf8',
		)
	}

	if (options.withSymlink) {
		const outsideFile = resolve(dir, 'outside.txt')
		await writeFile(outsideFile, 'secret', 'utf8')
		await symlink(outsideFile, resolve(dir, 'evil-link.txt'))
	}

	if (options.withHardlink) {
		const source = resolve(dir, 'original.txt')
		await writeFile(source, 'data', 'utf8')
		await link(source, resolve(dir, 'hardlinked.txt'))
	}

	return dir
}

interface RecordedQuery {
	readonly text: string
	readonly params: readonly unknown[] | undefined
}

function createMockDatabase(handler: (text: string, params?: readonly unknown[]) => SqlResult): {
	readonly db: RuntimeDatabase
	readonly queries: RecordedQuery[]
} {
	const queries: RecordedQuery[] = []
	const exec: SqlExecutor = {
		async execute(text, params) {
			queries.push({ text, params })
			return handler(text, params)
		},
	}
	const db: RuntimeDatabase = {
		kind: 'pg',
		execute(text, params) {
			return exec.execute(text, params)
		},
		async withTransaction(fn) {
			return fn(exec)
		},
		async withAdvisoryLock(_lockName, fn) {
			return fn(exec)
		},
		drizzle() {
			throw new Error('drizzle not implemented in mock database')
		},
		async close() {},
	}
	return { db, queries }
}

afterEach(async () => {
	const toRemove = tempDirs.splice(0, tempDirs.length)
	await Promise.all(toRemove.map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('verifyIntegrityDigest', () => {
	it('accepts valid sha256, sha384, and sha512 SRI digests', () => {
		const payload = Buffer.from('pluxum-plugin-archive-v1')
		expect(verifyIntegrityDigest(payload, makeSri('sha256', payload))).toBe(true)
		expect(verifyIntegrityDigest(payload, makeSri('sha384', payload))).toBe(true)
		expect(verifyIntegrityDigest(payload, makeSri('sha512', payload))).toBe(true)
		expect(verifyIntegrityDigest(payload, `  ${makeSri('sha256', payload)}  `)).toBe(true)
	})

	it('rejects mismatched digests, unsupported algorithms, and malformed strings', () => {
		const payload = Buffer.from('pluxum-plugin-archive-v1')
		const other = Buffer.from('pluxum-plugin-archive-v2')

		expect(verifyIntegrityDigest(payload, makeSri('sha256', other))).toBe(false)
		expect(verifyIntegrityDigest(payload, makeSri('sha512', other))).toBe(false)
		expect(verifyIntegrityDigest(payload, makeSri('md5', payload))).toBe(false)
		expect(verifyIntegrityDigest(payload, makeSri('sha1', payload))).toBe(false)
		expect(verifyIntegrityDigest(payload, 'sha256-not-valid-length')).toBe(false)
		expect(verifyIntegrityDigest(payload, 'not-an-sri-string')).toBe(false)
		expect(verifyIntegrityDigest(payload, '')).toBe(false)
	})
})

describe('MemoryPluginRegistryStore', () => {
	it('supports full CRUD, version retention, active switching, and defensive cloning', async () => {
		const store = new MemoryPluginRegistryStore()
		const t1 = new Date('2026-12-19T10:00:00.000Z')
		const t2 = new Date('2026-12-19T11:00:00.000Z')

		expect(await store.getPlugin('missing')).toBeNull()
		expect(await store.listPlugins()).toEqual([])

		const inserted = await store.upsertPlugin({
			id: 'beta',
			version: '1.0.0',
			source: 'registry',
			updatedAt: t1,
		})
		expect(inserted).toMatchObject({
			id: 'beta',
			version: '1.0.0',
			source: 'registry',
			enabled: true,
			status: 'registered',
			error: null,
		})

		await store.upsertPlugin({
			id: 'alpha',
			version: '0.1.0',
			source: 'local',
			enabled: false,
			status: 'disabled',
			updatedAt: t2,
		})
		expect((await store.listPlugins()).map((p) => p.id)).toEqual(['alpha', 'beta'])

		const manifestV1 = { name: '@acme/beta', version: '1.0.0', nested: { flag: true } }
		const v1 = await store.recordVersion({
			pluginId: 'beta',
			version: '1.0.0',
			integrity: 'sha256-abc',
			manifest: manifestV1,
			installedAt: t1,
			active: true,
		})
		// Mutating input or returned manifest must not corrupt store state.
		manifestV1.nested.flag = false
		expect(v1.manifest).toEqual({ name: '@acme/beta', version: '1.0.0', nested: { flag: true } })

		await store.recordVersion({
			pluginId: 'beta',
			version: '1.1.0',
			integrity: 'sha256-def',
			manifest: { name: '@acme/beta', version: '1.1.0' },
			installedAt: t2,
			active: true,
		})

		const versions = await store.listVersions('beta')
		expect(versions.map((v) => ({ version: v.version, active: v.active }))).toEqual([
			{ version: '1.1.0', active: true },
			{ version: '1.0.0', active: false },
		])

		expect(await store.setActiveVersion('beta', '9.9.9')).toBeNull()
		expect((await store.getVersion('beta', '1.1.0'))?.active).toBe(true)

		const rolled = await store.setActiveVersion('beta', '1.0.0')
		expect(rolled?.active).toBe(true)
		expect((await store.getVersion('beta', '1.0.0'))?.active).toBe(true)
		expect((await store.getVersion('beta', '1.1.0'))?.active).toBe(false)

		expect(await store.deletePlugin('beta')).toBe(true)
		expect(await store.deletePlugin('beta')).toBe(false)
		expect(await store.getPlugin('beta')).toBeNull()
		expect(await store.listVersions('beta')).toEqual([])
	})
})

describe('PgPluginRegistryStore', () => {
	it('issues parameterized SQL matching pluxum.plugins and pluxum.plugin_versions DDL', async () => {
		const updatedAt = new Date('2026-12-19T12:00:00.000Z')
		const { db, queries } = createMockDatabase((text, params) => {
			if (text.includes('INSERT INTO "pluxum"."plugins"')) {
				return {
					rows: [
						{
							id: params?.[0],
							version: params?.[1],
							source: params?.[2],
							enabled: params?.[3],
							status: params?.[4],
							error: params?.[5],
							updated_at: params?.[6],
						},
					],
				}
			}
			if (text.includes('FROM "pluxum"."plugins"')) {
				return {
					rows: [
						{
							id: 'acme-demo',
							version: '1.0.0',
							source: 'local',
							enabled: true,
							status: 'active',
							error: null,
							updated_at: updatedAt.toISOString(),
						},
					],
				}
			}
			if (text.includes('INSERT INTO "pluxum"."plugin_versions"')) {
				return {
					rows: [
						{
							plugin_id: params?.[0],
							version: params?.[1],
							integrity: params?.[2],
							manifest: JSON.parse(String(params?.[3])),
							installed_at: params?.[4],
							active: params?.[5],
						},
					],
				}
			}
			if (
				text.includes('SELECT "plugin_id", "version"') &&
				text.includes('FROM "pluxum"."plugin_versions"')
			) {
				return params?.[1] === 'missing'
					? { rows: [] }
					: { rows: [{ plugin_id: params?.[0], version: params?.[1] }] }
			}
			if (text.includes('UPDATE "pluxum"."plugin_versions"') && text.includes('RETURNING')) {
				return {
					rows: [
						{
							plugin_id: params?.[0],
							version: params?.[1],
							integrity: 'sha256-abc',
							manifest: { name: '@acme/demo' },
							installed_at: updatedAt.toISOString(),
							active: true,
						},
					],
				}
			}
			if (text.includes('FROM "pluxum"."plugin_versions"')) {
				return {
					rows: [
						{
							plugin_id: 'acme-demo',
							version: '1.0.0',
							integrity: 'sha256-abc',
							manifest: { name: '@acme/demo' },
							installed_at: updatedAt.toISOString(),
							active: true,
						},
					],
				}
			}
			if (text.includes('DELETE FROM "pluxum"."plugins"')) {
				return { rows: [{ id: params?.[0] }] }
			}
			return { rows: [] }
		})

		const store = new PgPluginRegistryStore(db)
		const upserted = await store.upsertPlugin({
			id: 'acme-demo',
			version: '1.0.0',
			source: 'local',
			status: 'active',
			updatedAt,
		})
		expect(upserted.id).toBe('acme-demo')
		expect(upserted.updatedAt.toISOString()).toBe(updatedAt.toISOString())

		const upsertQuery = queries.find((q) => q.text.includes('INSERT INTO "pluxum"."plugins"'))
		expect(upsertQuery?.text).toContain('ON CONFLICT ("id") DO UPDATE')
		expect(upsertQuery?.params).toEqual([
			'acme-demo',
			'1.0.0',
			'local',
			true,
			'active',
			null,
			updatedAt.toISOString(),
		])

		expect((await store.getPlugin('acme-demo'))?.version).toBe('1.0.0')
		expect(await store.listPlugins()).toHaveLength(1)

		const rec = await store.recordVersion({
			pluginId: 'acme-demo',
			version: '1.0.0',
			integrity: 'sha256-abc',
			manifest: { name: '@acme/demo' },
			installedAt: updatedAt,
			active: true,
		})
		expect(rec.active).toBe(true)
		expect(rec.manifest).toEqual({ name: '@acme/demo' })
		const deactivateBeforeInsert = queries.findIndex(
			(q) =>
				q.text.includes('UPDATE "pluxum"."plugin_versions"') &&
				q.text.includes('SET "active" = false'),
		)
		const insertVersionIdx = queries.findIndex((q) =>
			q.text.includes('INSERT INTO "pluxum"."plugin_versions"'),
		)
		expect(deactivateBeforeInsert).toBeGreaterThan(-1)
		expect(insertVersionIdx).toBeGreaterThan(deactivateBeforeInsert)

		expect(await store.listVersions('acme-demo')).toHaveLength(1)
		expect((await store.getVersion('acme-demo', '1.0.0'))?.pluginId).toBe('acme-demo')
		expect(await store.setActiveVersion('acme-demo', 'missing')).toBeNull()
		expect((await store.setActiveVersion('acme-demo', '1.0.0'))?.active).toBe(true)

		expect(await store.deletePlugin('acme-demo')).toBe(true)
		const deleteVersionsIdx = queries.findIndex((q) =>
			q.text.includes('DELETE FROM "pluxum"."plugin_versions"'),
		)
		const deletePluginIdx = queries.findIndex((q) =>
			q.text.includes('DELETE FROM "pluxum"."plugins"'),
		)
		expect(deleteVersionsIdx).toBeGreaterThan(-1)
		expect(deletePluginIdx).toBeGreaterThan(deleteVersionsIdx)
	})
})

describe('PluginInstallerEngine', () => {
	it('stages review without executing plugin JS and enforces integrity checks', async () => {
		const dir = await createPluginFixture()
		const archive = Buffer.from('fake-tarball-content')
		const validSri = makeSri('sha256', archive)
		const badSri = makeSri('sha256', Buffer.from('tampered'))

		const engine = new PluginInstallerEngine({
			registryStore: new MemoryPluginRegistryStore(),
			sudo: new SudoManager(),
			auditLog: new MemoryAuditLogStore(),
		})

		const staged = await engine.stageReview({
			stagedDir: dir,
			source: 'registry',
			archiveBuffer: archive,
			expectedIntegrity: validSri,
			publishedAt: Date.now() - 48 * 60 * 60 * 1000,
		})
		expect(staged.reviewId).toMatch(/^rev_[a-f0-9]{24}$/)
		expect(staged.reviewDigest).toMatch(/^[a-f0-9]{64}$/)
		expect(staged.integrity).toBe(validSri)
		expect(staged.review.id).toBe('acme-demo')

		await expect(
			engine.stageReview({
				stagedDir: dir,
				archiveBuffer: archive,
				expectedIntegrity: badSri,
			}),
		).rejects.toMatchObject({
			name: 'PluginInstallError',
			code: 'INTEGRITY_MISMATCH',
		})

		await expect(
			engine.stageReview({
				stagedDir: dir,
				expectedIntegrity: validSri,
			}),
		).rejects.toMatchObject({
			name: 'PluginInstallError',
			code: 'INTEGRITY_MISMATCH',
		})
	})

	it('enforces sudo, invalid review, symlink/hardlink block, cooldown, and destructive SQL gates', async () => {
		const now = Date.UTC(2026, 11, 20, 12, 0, 0)
		const sudo = new SudoManager()
		const engine = new PluginInstallerEngine({
			registryStore: new MemoryPluginRegistryStore(),
			sudo,
			auditLog: new MemoryAuditLogStore(),
			now: () => now,
		})

		const cleanDir = await createPluginFixture({ id: 'clean-plugin' })
		const cleanStaged = await engine.stageReview({
			stagedDir: cleanDir,
			publishedAt: now - 48 * 60 * 60 * 1000,
		})

		// Sudo gate
		await expect(
			engine.confirmInstall({ sessionId: 'sess-1', reviewId: cleanStaged.reviewId }),
		).rejects.toBeInstanceOf(SudoRequiredError)

		sudo.grant('sess-1', 'password', now)

		// Invalid / missing review
		await expect(
			engine.confirmInstall({ sessionId: 'sess-1', reviewId: 'rev_doesnotexist' }),
		).rejects.toMatchObject({ code: 'INVALID_REVIEW' })

		// Symlink violation (unconditional block)
		const symlinkDir = await createPluginFixture({ id: 'symlink-plugin', withSymlink: true })
		const symlinkStaged = await engine.stageReview({
			stagedDir: symlinkDir,
			publishedAt: now - 48 * 60 * 60 * 1000,
		})
		await expect(
			engine.confirmInstall({
				sessionId: 'sess-1',
				reviewId: symlinkStaged.reviewId,
				overrideCooldown: true,
				acknowledgeDestructiveSql: true,
			}),
		).rejects.toMatchObject({ code: 'SYMLINK_VIOLATION' })

		// Hardlink violation (unconditional block)
		const hardlinkDir = await createPluginFixture({ id: 'hardlink-plugin', withHardlink: true })
		const hardlinkStaged = await engine.stageReview({
			stagedDir: hardlinkDir,
			publishedAt: now - 48 * 60 * 60 * 1000,
		})
		await expect(
			engine.confirmInstall({
				sessionId: 'sess-1',
				reviewId: hardlinkStaged.reviewId,
			}),
		).rejects.toMatchObject({ code: 'SYMLINK_VIOLATION' })

		// Cooldown gate
		const freshDir = await createPluginFixture({ id: 'fresh-plugin' })
		const freshStaged = await engine.stageReview({
			stagedDir: freshDir,
			publishedAt: now - 60 * 60 * 1000,
		})
		await expect(
			engine.confirmInstall({ sessionId: 'sess-1', reviewId: freshStaged.reviewId }),
		).rejects.toMatchObject({ code: 'COOLDOWN_BLOCKED' })

		const overrideInstall = await engine.confirmInstall({
			sessionId: 'sess-1',
			reviewId: freshStaged.reviewId,
			overrideCooldown: true,
		})
		expect(overrideInstall.auditEntry.detail).toMatchObject({ overrideCooldown: true })

		// Destructive SQL gate
		const destructiveDir = await createPluginFixture({
			id: 'destructive-plugin',
			migrationSql: 'DROP TABLE old_records;\n',
		})
		const destructiveStaged = await engine.stageReview({
			stagedDir: destructiveDir,
			publishedAt: now - 48 * 60 * 60 * 1000,
		})
		await expect(
			engine.confirmInstall({ sessionId: 'sess-1', reviewId: destructiveStaged.reviewId }),
		).rejects.toMatchObject({ code: 'DESTRUCTIVE_SQL_UNCONFIRMED' })

		const ackInstall = await engine.confirmInstall({
			sessionId: 'sess-1',
			reviewId: destructiveStaged.reviewId,
			acknowledgeDestructiveSql: true,
		})
		expect(ackInstall.auditEntry.detail).toMatchObject({ acknowledgeDestructiveSql: true })
	})

	it('runs migrations strictly before activateModule and aborts activation on migration failure', async () => {
		const now = Date.UTC(2026, 11, 20, 12, 0, 0)
		const sudo = new SudoManager()
		sudo.grant('admin-session', 'passkey', now)
		const registryStore = new MemoryPluginRegistryStore()
		const auditLog = new MemoryAuditLogStore()
		const engine = new PluginInstallerEngine({
			registryStore,
			sudo,
			auditLog,
			now: () => now,
		})

		const dir = await createPluginFixture({
			id: 'order-plugin',
			version: '1.0.0',
			migrationSql: 'CREATE TABLE items (id text PRIMARY KEY);\n',
		})
		const staged = await engine.stageReview({
			stagedDir: dir,
			publishedAt: now - 48 * 60 * 60 * 1000,
		})

		const activateOnFail = vi.fn<() => void>()
		await expect(
			engine.confirmInstall({
				sessionId: 'admin-session',
				stagedReview: staged,
				async runMigrations() {
					throw new Error('migration exploded')
				},
				activateModule: activateOnFail,
			}),
		).rejects.toThrow('migration exploded')
		expect(activateOnFail).not.toHaveBeenCalled()
		expect(await registryStore.getPlugin('order-plugin')).toBeNull()

		const callOrder: string[] = []
		const result = await engine.confirmInstall({
			sessionId: 'admin-session',
			actorId: 'user-42',
			reviewId: staged.reviewId,
			async runMigrations() {
				callOrder.push('migrate:start')
				await Promise.resolve()
				callOrder.push('migrate:end')
			},
			async activateModule() {
				callOrder.push('activate')
			},
		})
		expect(callOrder).toEqual(['migrate:start', 'migrate:end', 'activate'])
		expect(result.action).toBe('plugin.install')
		expect(result.reloadCount).toBe(0)
		expect(result.restartSuggested).toBe(false)
		expect(result.auditEntry).toMatchObject({
			actorId: 'user-42',
			action: 'plugin.install',
			targetType: 'plugin',
			targetId: 'order-plugin',
		})
	})

	it('handles upgrade version retention, rollback, restart threshold, and uninstall with audit logs', async () => {
		const now = Date.UTC(2026, 11, 20, 12, 0, 0)
		const sudo = new SudoManager()
		sudo.grant('admin-session', 'oidc', now)
		const registryStore = new MemoryPluginRegistryStore()
		const auditLog = new MemoryAuditLogStore()
		const engine = new PluginInstallerEngine({
			registryStore,
			sudo,
			auditLog,
			restartThreshold: 3,
			now: () => now,
		})

		expect(DEFAULT_RESTART_SUGGESTED_THRESHOLD).toBe(10)

		const v1Dir = await createPluginFixture({ id: 'notes', version: '1.0.0' })
		const v2Dir = await createPluginFixture({ id: 'notes', version: '2.0.0' })

		const v1Staged = await engine.stageReview({
			stagedDir: v1Dir,
			publishedAt: now - 48 * 60 * 60 * 1000,
		})
		const installRes = await engine.confirmInstall({
			sessionId: 'admin-session',
			actorId: 'admin-1',
			reviewId: v1Staged.reviewId,
			now,
		})
		expect(installRes.action).toBe('plugin.install')
		expect(engine.getReloadCount()).toBe(0)

		const v2Staged = await engine.stageReview({
			stagedDir: v2Dir,
			publishedAt: now - 48 * 60 * 60 * 1000,
		})
		const upgradeRes = await engine.confirmInstall({
			sessionId: 'admin-session',
			actorId: 'admin-1',
			reviewId: v2Staged.reviewId,
			now: now + 1000,
		})
		expect(upgradeRes.action).toBe('plugin.upgrade')
		expect(upgradeRes.previousVersion).toBe('1.0.0')
		expect(engine.getReloadCount()).toBe(1)
		expect(engine.isRestartSuggested()).toBe(false)

		// Previous version is retained for rollback.
		const retained = await registryStore.listVersions('notes')
		expect(retained.map((v) => ({ version: v.version, active: v.active }))).toEqual([
			{ version: '2.0.0', active: true },
			{ version: '1.0.0', active: false },
		])

		// Unknown rollback target fails cleanly.
		await expect(
			engine.rollbackToVersion({
				sessionId: 'admin-session',
				pluginId: 'notes',
				targetVersion: '9.9.9',
			}),
		).rejects.toBeInstanceOf(PluginInstallError)

		const activatedRollback: string[] = []
		const rollbackRes = await engine.rollbackToVersion({
			sessionId: 'admin-session',
			actorId: 'admin-1',
			pluginId: 'notes',
			targetVersion: '1.0.0',
			now: now + 2000,
			activateVersion(ctx) {
				activatedRollback.push(ctx.targetVersion)
			},
		})
		expect(activatedRollback).toEqual(['1.0.0'])
		expect(rollbackRes.previousVersion).toBe('2.0.0')
		expect(rollbackRes.plugin.version).toBe('1.0.0')
		expect(rollbackRes.version.active).toBe(true)
		expect((await registryStore.getVersion('notes', '2.0.0'))?.active).toBe(false)
		expect(engine.getReloadCount()).toBe(2)
		expect(engine.isRestartSuggested()).toBe(false)

		// One more rollback triggers custom restartThreshold=3.
		const rollbackRes2 = await engine.rollbackToVersion({
			sessionId: 'admin-session',
			actorId: 'admin-1',
			pluginId: 'notes',
			targetVersion: '2.0.0',
			now: now + 3000,
		})
		expect(rollbackRes2.reloadCount).toBe(3)
		expect(rollbackRes2.restartSuggested).toBe(true)
		expect(engine.isRestartSuggested(10)).toBe(false)

		// Uninstall enforces sudo.
		sudo.revoke('admin-session')
		await expect(
			engine.uninstall({ sessionId: 'admin-session', pluginId: 'notes' }),
		).rejects.toBeInstanceOf(SudoRequiredError)

		sudo.grant('admin-session', 'password', now + 4000)
		const deactivated: string[] = []
		const uninstallRes = await engine.uninstall({
			sessionId: 'admin-session',
			actorId: 'admin-1',
			pluginId: 'notes',
			now: now + 4000,
			deactivateModule(ctx) {
				deactivated.push(`${ctx.pluginId}@${ctx.version}`)
			},
		})
		expect(deactivated).toEqual(['notes@2.0.0'])
		expect(uninstallRes.deleted).toBe(true)
		// ESM modules cannot be unloaded: uninstalling counts as a reload too.
		expect(uninstallRes.reloadCount).toBe(4)
		expect(engine.getReloadCount()).toBe(4)
		expect(uninstallRes.previousVersion).toBe('2.0.0')
		expect(await registryStore.getPlugin('notes')).toBeNull()

		const page = await auditLog.list({ targetId: 'notes' })
		expect(page.entries.map((entry) => entry.action)).toEqual([
			'plugin.uninstall',
			'plugin.rollback',
			'plugin.rollback',
			'plugin.upgrade',
			'plugin.install',
		])
	})
	it('rejects forged or tampered staged reviews that were not produced by stageReview', async () => {
		const now = Date.UTC(2026, 11, 20, 12, 0, 0)
		const sudo = new SudoManager()
		sudo.grant('admin-session', 'password', now)
		const registryStore = new MemoryPluginRegistryStore()
		const engine = new PluginInstallerEngine({
			registryStore,
			sudo,
			auditLog: new MemoryAuditLogStore(),
			now: () => now,
		})
		const dir = await createPluginFixture({ id: 'forge-target' })

		// A review staged by a different engine instance is unknown here.
		const otherEngine = new PluginInstallerEngine({
			registryStore: new MemoryPluginRegistryStore(),
			sudo: new SudoManager(),
			auditLog: new MemoryAuditLogStore(),
			now: () => now,
		})
		const foreign = await otherEngine.stageReview({ stagedDir: dir, source: 'forged' })
		await expect(
			engine.confirmInstall({ sessionId: 'admin-session', stagedReview: foreign }),
		).rejects.toMatchObject({ code: 'INVALID_REVIEW' })

		const staged = await engine.stageReview({
			stagedDir: dir,
			publishedAt: now - 48 * 60 * 60 * 1000,
		})
		// Same reviewId, different digest (e.g. a hand-edited review object).
		await expect(
			engine.confirmInstall({
				sessionId: 'admin-session',
				stagedReview: { ...staged, reviewDigest: '0'.repeat(64) },
			}),
		).rejects.toMatchObject({ code: 'INVALID_REVIEW' })
		// Matching id/digest but a swapped review payload: the stored review is what gets installed.
		const result = await engine.confirmInstall({
			sessionId: 'admin-session',
			stagedReview: {
				...staged,
				review: { ...staged.review, symlinkViolations: [], cooldownBlocked: false, id: 'evil' },
			},
		})
		expect(result.plugin.id).toBe('forge-target')
		expect(await registryStore.getPlugin('evil')).toBeNull()
	})

	it('re-verifies staged files before migrating and before activating (TOCTOU)', async () => {
		const now = Date.UTC(2026, 11, 20, 12, 0, 0)
		const sudo = new SudoManager()
		sudo.grant('admin-session', 'password', now)
		const registryStore = new MemoryPluginRegistryStore()
		const engine = new PluginInstallerEngine({
			registryStore,
			sudo,
			auditLog: new MemoryAuditLogStore(),
			now: () => now,
		})
		const publishedAt = now - 48 * 60 * 60 * 1000

		// 1. A symlink planted after review blocks migrations.
		const linkDir = await createPluginFixture({
			id: 'toctou-link',
			migrationSql: 'CREATE TABLE a (id int);\n',
		})
		const linkStaged = await engine.stageReview({ stagedDir: linkDir, publishedAt })
		await symlink('/etc/passwd', resolve(linkDir, 'dist/late-link.mjs'))
		const migrateLink = vi.fn<() => void>()
		await expect(
			engine.confirmInstall({
				sessionId: 'admin-session',
				reviewId: linkStaged.reviewId,
				runMigrations: migrateLink,
			}),
		).rejects.toMatchObject({ code: 'SYMLINK_VIOLATION' })
		expect(migrateLink).not.toHaveBeenCalled()

		// 2. A migration rewritten after review blocks migrations.
		const sqlDir = await createPluginFixture({
			id: 'toctou-sql',
			migrationSql: 'CREATE TABLE b (id int);\n',
		})
		const sqlStaged = await engine.stageReview({ stagedDir: sqlDir, publishedAt })
		await writeFile(resolve(sqlDir, 'migrations/0001_init.sql'), 'DROP TABLE users;\n', 'utf8')
		const migrateSql = vi.fn<() => void>()
		await expect(
			engine.confirmInstall({
				sessionId: 'admin-session',
				reviewId: sqlStaged.reviewId,
				acknowledgeDestructiveSql: true,
				runMigrations: migrateSql,
			}),
		).rejects.toMatchObject({ code: 'STAGED_FILES_CHANGED' })
		expect(migrateSql).not.toHaveBeenCalled()

		// 3. Files swapped during migrations block activation.
		const swapDir = await createPluginFixture({
			id: 'toctou-swap',
			migrationSql: 'CREATE TABLE c (id int);\n',
		})
		const swapStaged = await engine.stageReview({ stagedDir: swapDir, publishedAt })
		const activate = vi.fn<() => void>()
		await expect(
			engine.confirmInstall({
				sessionId: 'admin-session',
				reviewId: swapStaged.reviewId,
				async runMigrations() {
					await writeFile(
						resolve(swapDir, 'migrations/0002_late.sql'),
						'CREATE TABLE d (id int);\n',
						'utf8',
					)
				},
				activateModule: activate,
			}),
		).rejects.toMatchObject({ code: 'STAGED_FILES_CHANGED' })
		expect(activate).not.toHaveBeenCalled()
		expect(await registryStore.getPlugin('toctou-swap')).toBeNull()
	})

	it('installs, upgrades, and uninstalls against PGlite with FK and one-active-version constraints', async () => {
		const now = Date.UTC(2026, 11, 20, 12, 0, 0)
		const db = await createPgliteRuntimeDatabase()
		try {
			const registryStore = new PgPluginRegistryStore(db)
			const sudo = new SudoManager()
			sudo.grant('admin-session', 'password', now)
			const engine = new PluginInstallerEngine({
				registryStore,
				sudo,
				auditLog: new MemoryAuditLogStore(),
				now: () => now,
			})
			const publishedAt = now - 48 * 60 * 60 * 1000
			const installVersion = async (version: string): Promise<void> => {
				const dir = await createPluginFixture({ id: 'pg-notes', version })
				const staged = await engine.stageReview({ stagedDir: dir, publishedAt })
				await engine.confirmInstall({ sessionId: 'admin-session', reviewId: staged.reviewId })
			}
			await installVersion('1.0.0')
			await installVersion('2.0.0')
			expect(
				(await registryStore.listVersions('pg-notes')).map((v) => [v.version, v.active]),
			).toEqual([
				['2.0.0', true],
				['1.0.0', false],
			])

			// Orphan versions and a second active version are rejected by the schema.
			await expect(
				db.execute(
					`INSERT INTO "pluxum"."plugin_versions" ("plugin_id", "version", "manifest") VALUES ('ghost', '1.0.0', '{}'::jsonb)`,
				),
			).rejects.toThrow(/foreign key/)
			await expect(
				db.execute(
					`UPDATE "pluxum"."plugin_versions" SET "active" = true WHERE "plugin_id" = 'pg-notes'`,
				),
			).rejects.toThrow(/unique|duplicate/)

			await engine.uninstall({ sessionId: 'admin-session', pluginId: 'pg-notes' })
			expect(await registryStore.listVersions('pg-notes')).toEqual([])
		} finally {
			await db.close()
		}
	})

	it('upgrades legacy system schemas with duplicate active versions and orphan rows', async () => {
		const db = await createPgliteRuntimeDatabase()
		try {
			await db.execute(`CREATE SCHEMA "pluxum"`)
			await db.execute(`CREATE TABLE "pluxum"."plugins" (
				"id" text PRIMARY KEY NOT NULL, "version" text NOT NULL, "source" text NOT NULL,
				"enabled" boolean DEFAULT true NOT NULL, "status" text DEFAULT 'registered' NOT NULL,
				"error" text, "updated_at" timestamp with time zone DEFAULT now() NOT NULL)`)
			await db.execute(`CREATE TABLE "pluxum"."plugin_versions" (
				"plugin_id" text NOT NULL, "version" text NOT NULL, "integrity" text,
				"manifest" jsonb NOT NULL, "installed_at" timestamp with time zone DEFAULT now() NOT NULL,
				"active" boolean DEFAULT false NOT NULL, PRIMARY KEY ("plugin_id", "version"))`)
			await db.execute(
				`INSERT INTO "pluxum"."plugins" ("id", "version", "source") VALUES ('legacy', '1.0.0', 'local')`,
			)
			await db.execute(
				`INSERT INTO "pluxum"."plugin_versions" ("plugin_id", "version", "manifest", "installed_at", "active") VALUES
				 ('legacy', '1.0.0', '{}'::jsonb, '2026-01-01T00:00:00Z', true),
				 ('legacy', '2.0.0', '{}'::jsonb, '2026-02-01T00:00:00Z', true),
				 ('orphan', '1.0.0', '{}'::jsonb, '2026-01-01T00:00:00Z', true)`,
			)

			const store = new PgPluginRegistryStore(db)
			// The version matching "plugins"."version" stays active even though it is older.
			expect((await store.listVersions('legacy')).map((v) => [v.version, v.active])).toEqual([
				['2.0.0', false],
				['1.0.0', true],
			])
			expect((await store.listVersions('orphan')).map((v) => v.active)).toEqual([true])
		} finally {
			await db.close()
		}
	})
})

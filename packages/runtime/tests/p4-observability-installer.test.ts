import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
	buildPluginInstallReview,
	COOLDOWN_MS,
	isWithinCooldownPeriod,
} from '../src/installer/review.ts'
import {
	DEFAULT_OIDC_AUTH_MAX_AGE_SECONDS,
	DEFAULT_SUDO_TTL_MS,
	isOidcAuthTimeFresh,
	SudoManager,
	SudoRequiredError,
} from '../src/installer/sudo.ts'
import { readPluginManifest } from '../src/loader/manifest.ts'
import { EventLoopMonitor, PluginMetricsRegistry } from '../src/observability/metrics.ts'

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(resolve(tmpdir(), prefix))
	tempDirs.push(dir)
	return dir
}

afterEach(async () => {
	const toRemove = tempDirs.splice(0, tempDirs.length)
	await Promise.all(toRemove.map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('EventLoopMonitor', () => {
	it('tracks lifecycle state and returns finite non-negative lag metrics', async () => {
		const monitor = new EventLoopMonitor({ resolutionMs: 10 })
		expect(monitor.enabled).toBe(false)

		const initial = monitor.snapshot()
		expect(initial).toEqual({
			enabled: false,
			resolutionMs: 10,
			minMs: 0,
			maxMs: 0,
			meanMs: 0,
			p50Ms: 0,
			p95Ms: 0,
			p99Ms: 0,
		})

		monitor.start()
		// Calling start twice is a no-op.
		monitor.start()
		expect(monitor.enabled).toBe(true)

		await new Promise<void>((resolveTimer) => {
			setTimeout(resolveTimer, 35)
		})

		const active = monitor.snapshot()
		expect(active.enabled).toBe(true)
		for (const value of [
			active.minMs,
			active.maxMs,
			active.meanMs,
			active.p50Ms,
			active.p95Ms,
			active.p99Ms,
		]) {
			expect(Number.isFinite(value)).toBe(true)
			expect(value).toBeGreaterThanOrEqual(0)
		}
		expect(active.maxMs).toBeGreaterThanOrEqual(active.minMs)
		expect(active.p99Ms).toBeGreaterThanOrEqual(active.p50Ms)

		monitor.reset()
		const afterReset = monitor.snapshot()
		expect(afterReset.enabled).toBe(true)
		expect(afterReset.maxMs).toBe(0)
		expect(afterReset.meanMs).toBe(0)

		monitor.stop()
		// Calling stop twice is a no-op.
		monitor.stop()
		expect(monitor.enabled).toBe(false)
	})

	it('rejects non-positive resolutionMs', () => {
		expect(() => new EventLoopMonitor({ resolutionMs: 0 })).toThrow(RangeError)
		expect(() => new EventLoopMonitor({ resolutionMs: -5 })).toThrow(RangeError)
	})
})

describe('PluginMetricsRegistry', () => {
	it('measures sync and async successes while rethrowing errors untouched', async () => {
		const registry = new PluginMetricsRegistry()

		const syncResult = registry.measure('posts', 'hook', 'beforeCreate', () => 42)
		expect(syncResult).toBe(42)

		const syncBoom = new Error('sync boom')
		expect(() =>
			registry.measure('posts', 'hook', 'beforeCreate', () => {
				throw syncBoom
			}),
		).toThrow(syncBoom)

		const asyncResult = await registry.measure('search', 'action', 'query', async () => {
			await Promise.resolve()
			return 'ok'
		})
		expect(asyncResult).toBe('ok')

		const asyncBoom = new TypeError('async boom')
		await expect(
			registry.measure('search', 'action', 'query', async () => {
				await Promise.resolve()
				throw asyncBoom
			}),
		).rejects.toBe(asyncBoom)

		const snapshot = registry.snapshot()
		expect(snapshot.map((entry) => entry.pluginId)).toEqual(['posts', 'search'])

		const posts = snapshot[0]
		expect(posts?.count).toBe(2)
		expect(posts?.errorCount).toBe(1)
		expect(posts?.lastError).toBe('sync boom')
		expect(posts?.lastErrorAt).not.toBeNull()
		expect(posts?.operations[0]).toMatchObject({
			pluginId: 'posts',
			kind: 'hook',
			name: 'beforeCreate',
			count: 2,
			errorCount: 1,
			lastError: 'sync boom',
		})

		const search = snapshot[1]
		expect(search?.count).toBe(2)
		expect(search?.errorCount).toBe(1)
		expect(search?.lastError).toBe('async boom')
		expect(search?.operations[0]).toMatchObject({
			pluginId: 'search',
			kind: 'action',
			name: 'query',
			count: 2,
			errorCount: 1,
			lastError: 'async boom',
		})
	})

	it('ranks slow and failing plugins with threshold and limit', () => {
		const registry = new PluginMetricsRegistry()
		registry.record('alpha', 'hook', 'fast', 5)
		registry.record('beta', 'action', 'slow', 120)
		registry.record('beta', 'hook', 'tiny', 10)
		registry.record('gamma', 'job', 'medium', 80)
		registry.record('delta', 'extension', 'broken', 12, new Error('db timeout'))

		const slow = registry.slowPlugins({ thresholdMs: 50, limit: 10 })
		expect(slow.map((item) => item.pluginId)).toEqual(['beta', 'gamma', 'delta'])
		expect(slow[0]?.slowestOperation?.name).toBe('slow')
		expect(slow[0]?.maxMs).toBe(120)
		expect(slow[0]?.avgMs).toBe(65)
		expect(slow[2]).toMatchObject({
			pluginId: 'delta',
			errorCount: 1,
			lastError: 'db timeout',
		})

		const limited = registry.slowPlugins({ thresholdMs: 0, limit: 2 })
		expect(limited.map((item) => item.pluginId)).toEqual(['beta', 'gamma'])

		expect(registry.slowPlugins({ limit: 0 })).toEqual([])

		registry.reset()
		expect(registry.snapshot()).toEqual([])
	})
})

describe('buildPluginInstallReview', () => {
	it('generates a static review without executing plugin JS and detects destructive SQL', async () => {
		const dir = await createTempDir('pluxum-review-')
		await mkdir(resolve(dir, 'dist'), { recursive: true })
		await mkdir(resolve(dir, 'migrations'), { recursive: true })

		const pkgJson = {
			name: '@acme/pluxum-demo',
			version: '1.2.3',
			exports: { '.': { import: './dist/server.mjs' } },
			dependencies: { zod: '^4.0.0' },
			peerDependencies: { '@pluxum/sdk': '^1.0.0' },
			pluxum: {
				id: 'acme-demo',
				engine: '^2.0.0',
				title: { en: 'Acme Demo' },
				category: 'tools',
				inject: ['api'],
				optional: ['mail'],
				provides: 'demo',
				capabilities: {
					database: true,
					network: ['api.example.com'],
				},
			},
		}
		await writeFile(resolve(dir, 'package.json'), JSON.stringify(pkgJson, null, 2), 'utf8')
		// Must never be imported or executed during static review.
		await writeFile(
			resolve(dir, 'dist/server.mjs'),
			"throw new Error('must not execute plugin JS during static review')\n",
			'utf8',
		)
		const safeSql = 'CREATE TABLE demo_items (id text PRIMARY KEY);\n'
		const destructiveSql = [
			'DROP TABLE legacy_demo;',
			'TRUNCATE demo_cache;',
			'ALTER TABLE demo_items ALTER COLUMN id TYPE uuid;',
		].join('\n')
		await writeFile(resolve(dir, 'migrations/0002_destructive.sql'), destructiveSql, 'utf8')
		await writeFile(resolve(dir, 'migrations/0001_init.sql'), safeSql, 'utf8')

		const now = Date.UTC(2026, 11, 20, 12, 0, 0)
		const review = await buildPluginInstallReview(dir, {
			now,
			publishedAt: new Date(now - 2 * 60 * 60 * 1000),
			publisher: 'acme-bot',
			sigstore: { verified: true, issuer: 'https://token.actions.githubusercontent.com' },
			marketReviewed: true,
			changelog: 'Initial release',
		})

		expect(review.id).toBe('acme-demo')
		expect(review.name).toBe('@acme/pluxum-demo')
		expect(review.version).toBe('1.2.3')
		expect(review.engine).toBe('^2.0.0')
		expect(review.category).toBe('tools')
		expect(review.title).toEqual({ en: 'Acme Demo' })
		expect(review.capabilities).toEqual({ database: true, network: ['api.example.com'] })
		expect(review.inject).toEqual(['api'])
		expect(review.optional).toEqual(['mail'])
		expect(review.provides).toBe('demo')
		expect(review.dependencies).toEqual({ zod: '^4.0.0' })
		expect(review.peerDependencies).toEqual({ '@pluxum/sdk': '^1.0.0' })
		expect(review.fileCount).toBe(4)
		expect(review.totalBytes).toBeGreaterThan(0)
		expect(review.symlinkViolations).toEqual([])
		expect(review.hasDestructiveSql).toBe(true)
		expect(review.migrations.map((m) => m.filename)).toEqual([
			'0001_init.sql',
			'0002_destructive.sql',
		])
		expect(review.migrations[0]?.sql).toBe(safeSql)
		expect(review.migrations[0]?.destructiveFindings).toEqual([])
		expect(review.migrations[1]?.sql).toBe(destructiveSql)
		expect(review.migrations[1]?.destructiveFindings.map((f) => f.kind)).toEqual([
			'drop-table',
			'truncate',
			'alter-column-type',
		])
		expect(review.cooldownMs).toBe(COOLDOWN_MS)
		expect(review.cooldownBlocked).toBe(true)
		expect(review.publisher).toBe('acme-bot')
		expect(review.sigstore?.verified).toBe(true)
		expect(review.marketReviewed).toBe(true)
		expect(review.changelog).toBe('Initial release')
	})

	it('detects symlink and hardlink violations without reading through them', async () => {
		const dir = await createTempDir('pluxum-review-links-')
		const outside = await createTempDir('pluxum-review-outside-')
		const secretFile = resolve(outside, 'secret.sql')
		await writeFile(secretFile, 'DROP TABLE outside_secret;', 'utf8')

		await mkdir(resolve(dir, 'migrations'), { recursive: true })
		await writeFile(
			resolve(dir, 'package.json'),
			JSON.stringify({
				name: 'acme-links',
				version: '1.0.0',
				pluxum: { id: 'acme-links' },
			}),
			'utf8',
		)
		await writeFile(
			resolve(dir, 'migrations/0001_safe.sql'),
			'CREATE TABLE ok_table (id int PRIMARY KEY);',
			'utf8',
		)
		await symlink(secretFile, resolve(dir, 'migrations/0002_evil.sql'))

		const target = resolve(dir, 'original.txt')
		await writeFile(target, 'hello', 'utf8')
		await link(target, resolve(dir, 'hardlink.txt'))

		const review = await buildPluginInstallReview(dir)
		expect(review.migrations.map((m) => m.filename)).toEqual(['0001_safe.sql'])
		expect(review.hasDestructiveSql).toBe(false)
		expect(review.symlinkViolations).toEqual([
			{ path: 'hardlink.txt', reason: 'hardlink' },
			{ path: 'migrations/0002_evil.sql', reason: 'symlink' },
			{ path: 'original.txt', reason: 'hardlink' },
		])
	})

	it('refuses to read a symlinked package.json', async () => {
		const dir = await createTempDir('pluxum-review-pkg-symlink-')
		const outside = await createTempDir('pluxum-review-pkg-outside-')
		const outsidePkg = resolve(outside, 'package.json')
		await writeFile(
			outsidePkg,
			JSON.stringify({ name: 'evil', version: '1.0.0', pluxum: { id: 'evil' } }),
			'utf8',
		)
		await symlink(outsidePkg, resolve(dir, 'package.json'))

		await expect(buildPluginInstallReview(dir)).rejects.toThrow(/package\.json/)
	})

	it('reports special files (sockets/FIFOs/devices) as violations', async () => {
		const dir = await createTempDir('pluxum-review-special-')
		await writeFile(
			resolve(dir, 'package.json'),
			JSON.stringify({ name: 'acme-special', version: '1.0.0', pluxum: { id: 'acme-special' } }),
			'utf8',
		)
		const server = createServer()
		await new Promise<void>((resolveListen) => {
			server.listen(resolve(dir, 'evil.sock'), resolveListen)
		})
		try {
			const review = await buildPluginInstallReview(dir)
			expect(review.symlinkViolations).toEqual([{ path: 'evil.sock', reason: 'special-file' }])
			expect(review.fileCount).toBe(1)
		} finally {
			await new Promise<void>((resolveClose) => {
				server.close(() => resolveClose())
			})
		}
	})
})

async function writeEntryPackage(dir: string, entry: string): Promise<void> {
	await writeFile(
		resolve(dir, 'package.json'),
		JSON.stringify({
			name: 'acme-entry',
			version: '1.0.0',
			pluxum: { id: 'acme-entry', entry },
		}),
		'utf8',
	)
}

describe('readPluginManifest entry path hardening', () => {
	it('accepts regular and not-yet-built entries but rejects lexical escapes', async () => {
		const dir = await createTempDir('pluxum-entry-ok-')
		await mkdir(resolve(dir, 'dist'), { recursive: true })
		await writeFile(resolve(dir, 'dist/server.mjs'), 'export default {}\n', 'utf8')
		await writeEntryPackage(dir, './dist/server.mjs')
		expect((await readPluginManifest(dir)).entryPath).toBe(resolve(dir, 'dist/server.mjs'))

		await writeEntryPackage(dir, './build/missing.mjs')
		expect((await readPluginManifest(dir)).entryPath).toBe(resolve(dir, 'build/missing.mjs'))

		await writeEntryPackage(dir, '../outside.mjs')
		await expect(readPluginManifest(dir)).rejects.toThrow(/escapes plugin directory/)
	})

	it('rejects entries reached through a symlinked file or directory', async () => {
		const dir = await createTempDir('pluxum-entry-link-')
		const outside = await createTempDir('pluxum-entry-outside-')
		await writeFile(resolve(outside, 'server.mjs'), 'export default {}\n', 'utf8')

		await symlink(outside, resolve(dir, 'dist'))
		await writeEntryPackage(dir, './dist/server.mjs')
		await expect(readPluginManifest(dir)).rejects.toThrow(/symlink/)

		await mkdir(resolve(dir, 'lib'), { recursive: true })
		await writeFile(resolve(dir, 'lib/real.mjs'), 'export default {}\n', 'utf8')
		await symlink(resolve(dir, 'lib/real.mjs'), resolve(dir, 'lib/entry.mjs'))
		await writeEntryPackage(dir, './lib/entry.mjs')
		await expect(readPluginManifest(dir)).rejects.toThrow(/symlink/)
	})
})

describe('isWithinCooldownPeriod', () => {
	const now = Date.UTC(2026, 11, 20, 12, 0, 0)

	it('enforces the 24-hour boundary accurately', () => {
		expect(isWithinCooldownPeriod(undefined, now)).toBe(false)
		expect(isWithinCooldownPeriod(null, now)).toBe(false)
		expect(isWithinCooldownPeriod(now - COOLDOWN_MS + 1, now)).toBe(true)
		expect(isWithinCooldownPeriod(now - COOLDOWN_MS, now)).toBe(false)
		expect(isWithinCooldownPeriod(now - COOLDOWN_MS - 1000, now)).toBe(false)
		// Future publish timestamp stays blocked.
		expect(isWithinCooldownPeriod(now + 60_000, now)).toBe(true)
		// ISO string timestamps work too.
		expect(isWithinCooldownPeriod(new Date(now - 60_000).toISOString(), now)).toBe(true)
		// Invalid timestamp fails closed.
		expect(isWithinCooldownPeriod('not-a-date', now)).toBe(true)
		// Custom cooldown window.
		expect(isWithinCooldownPeriod(now - 5_000, now, 10_000)).toBe(true)
		expect(isWithinCooldownPeriod(now - 15_000, now, 10_000)).toBe(false)
	})
})

describe('SudoManager', () => {
	it('grants, reports status, requires, expires, prunes, and revokes grants', () => {
		const manager = new SudoManager()
		expect(manager.ttlMs).toBe(DEFAULT_SUDO_TTL_MS)

		const t0 = 1_700_000_000_000
		expect(manager.status('sess-1', t0)).toEqual({ active: false, remainingMs: 0 })
		expect(() => manager.require('sess-1', t0)).toThrow(SudoRequiredError)

		const granted = manager.grant('sess-1', 'passkey', t0)
		expect(granted).toEqual({
			active: true,
			method: 'passkey',
			grantedAt: t0,
			expiresAt: t0 + DEFAULT_SUDO_TTL_MS,
			remainingMs: DEFAULT_SUDO_TTL_MS,
		})

		const mid = t0 + 120_000
		expect(manager.require('sess-1', mid)).toEqual({
			active: true,
			method: 'passkey',
			grantedAt: t0,
			expiresAt: t0 + DEFAULT_SUDO_TTL_MS,
			remainingMs: DEFAULT_SUDO_TTL_MS - 120_000,
		})

		// Expired at exact TTL boundary.
		const atExpiry = t0 + DEFAULT_SUDO_TTL_MS
		expect(manager.status('sess-1', atExpiry)).toEqual({ active: false, remainingMs: 0 })
		expect(() => manager.require('sess-1', atExpiry)).toThrow(SudoRequiredError)

		// Prune removes only expired sessions.
		manager.grant('sess-old', 'password', t0)
		manager.grant('sess-new', 'oidc', t0 + 500_000)
		expect(manager.prune(atExpiry)).toBe(1)
		expect(manager.status('sess-old', atExpiry).active).toBe(false)
		expect(manager.status('sess-new', atExpiry).active).toBe(true)

		// Revoke removes active session.
		expect(manager.revoke('sess-new')).toBe(true)
		expect(manager.revoke('sess-new')).toBe(false)
		expect(manager.status('sess-new', atExpiry).active).toBe(false)
	})

	it('validates constructor ttlMs and empty sessionId', () => {
		expect(() => new SudoManager({ ttlMs: 0 })).toThrow(RangeError)
		const manager = new SudoManager()
		expect(() => manager.grant('   ', 'password')).toThrow(TypeError)
	})
})

describe('isOidcAuthTimeFresh', () => {
	const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0)
	const nowSec = Math.floor(nowMs / 1000)

	it('accepts recent auth_time values and tolerates minor future clock skew', () => {
		expect(isOidcAuthTimeFresh(nowSec, DEFAULT_OIDC_AUTH_MAX_AGE_SECONDS, nowMs)).toBe(true)
		expect(isOidcAuthTimeFresh(nowSec - 60, 60, nowMs)).toBe(true)
		expect(isOidcAuthTimeFresh(nowSec + 15, 60, nowMs)).toBe(true)
	})

	it('rejects missing, non-finite, stale, or excessively future-skewed timestamps', () => {
		expect(isOidcAuthTimeFresh(undefined, 60, nowMs)).toBe(false)
		expect(isOidcAuthTimeFresh(null, 60, nowMs)).toBe(false)
		expect(isOidcAuthTimeFresh(Number.NaN, 60, nowMs)).toBe(false)
		expect(isOidcAuthTimeFresh(Number.POSITIVE_INFINITY, 60, nowMs)).toBe(false)
		expect(isOidcAuthTimeFresh(0, 60, nowMs)).toBe(false)
		expect(isOidcAuthTimeFresh(-10, 60, nowMs)).toBe(false)
		expect(isOidcAuthTimeFresh(nowSec - 61, 60, nowMs)).toBe(false)
		expect(isOidcAuthTimeFresh(nowSec + 31, 60, nowMs)).toBe(false)
	})
})

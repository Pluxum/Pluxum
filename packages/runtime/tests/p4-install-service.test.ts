import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import * as sdk from '@pluxum/sdk'
import type { Services } from '@pluxum/sdk'
import pino from 'pino'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createPgliteRuntimeDatabase, type RuntimeDatabase } from '../src/db/driver.ts'
import { MemoryPluginRegistryStore } from '../src/installer/registry-store.ts'
import { PluginInstallService } from '../src/installer/service.ts'
import { SudoRequiredError } from '../src/installer/sudo.ts'
import { PluxumRuntime, type PluxumRuntimeOptions } from '../src/lifecycle/container.ts'
import {
	packTgz,
	startFakeNpmRegistry,
	type FakeNpmRegistry,
	type PublishOptions,
} from './helpers/npm-fixture.ts'

const NOW = Date.UTC(2026, 11, 21)
let clock = NOW
const SESSION = 'admin-session'
const EVENTS: string[] = []

// Plugin files run outside the test bundle, so they take the SDK instance under test from here.
Reflect.set(globalThis, 'pluxumInstallTest', { sdk, events: EVENTS })

interface PluginOptions {
	readonly id?: string
	readonly name?: string
	readonly version?: string
	readonly engine?: string | null
	readonly inject?: readonly string[]
	readonly provides?: string
	readonly migrations?: Readonly<Record<string, string>>
	readonly setup?: string
	readonly source?: string
	readonly packageJson?: Readonly<Record<string, unknown>>
	readonly publish?: PublishOptions
}

let registry: FakeNpmRegistry
let pluginsDir: string
const cleanups: Array<() => Promise<unknown>> = []

function publish(options: PluginOptions = {}): string {
	const id = options.id ?? 'hello'
	const name = options.name ?? `pluxum-plugin-${id}`
	const version = options.version ?? '1.0.0'
	const spec = { id, inject: options.inject, provides: options.provides }
	const tag = `${id}@${version}`
	const source =
		options.source ??
		`const { sdk, events } = globalThis.pluxumInstallTest
events.push('import ${tag}')
export default class extends sdk.definePlugin(${JSON.stringify(spec)}) {
	setup() {
		${options.setup ?? ''}
		events.push('start ${tag}')
		this.ctx.onDispose(() => events.push('stop ${tag}'))
		return { version: '${version}' }
	}
}
`
	const pkg = {
		name,
		version,
		type: 'module',
		pluxum: {
			id,
			engine: options.engine === null ? undefined : (options.engine ?? '^1.0.0'),
			inject: options.inject,
			provides: options.provides,
		},
		...options.packageJson,
	}
	registry.publish(
		name,
		version,
		packTgz([
			{ path: 'package/package.json', content: JSON.stringify(pkg) },
			{ path: 'package/dist/server.mjs', content: source },
			...Object.entries(options.migrations ?? {}).map(([file, sql]) => ({
				path: `package/migrations/${file}`,
				content: sql,
			})),
		]),
		options.publish,
	)
	return name
}

function boot(options: PluxumRuntimeOptions = {}) {
	const runtime = new PluxumRuntime({ logger: pino({ level: 'silent' }), ...options })
	cleanups.push(() => runtime.close())
	runtime.getSudo().grant(SESSION, 'password', NOW)
	const service = new PluginInstallService({
		runtime,
		pluginsDir,
		registry: registry.url,
		// Audit entries sort by time, so no two calls see the same one.
		now: () => (clock += 1),
	})
	const install = async (name: string, version?: string) => {
		const staged = await service.stageFromNpm({ name, version })
		return service.confirmInstall({
			reviewId: staged.reviewId,
			reviewDigest: staged.reviewDigest,
			sessionId: SESSION,
			actorId: 'admin',
		})
	}
	return { runtime, service, install, store: runtime.getRegistryStore() }
}

const dirs = async () => (await readdir(pluginsDir)).toSorted()
const stagedDirs = () => readdir(resolve(pluginsDir, '.staging'))

function serviceUser(id: string, spec: { inject?: string[]; optional?: string[] }) {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- made-up service names
	const services = spec as { inject?: Array<keyof Services>; optional?: Array<keyof Services> }
	return class extends sdk.definePlugin({ id, ...services }) {
		setup() {
			EVENTS.push(`start ${id}`)
			this.ctx.onDispose(() => {
				EVENTS.push(`stop ${id}`)
			})
		}
	}
}

beforeAll(async () => {
	registry = await startFakeNpmRegistry()
})
afterAll(() => registry.close())
beforeEach(async () => {
	pluginsDir = await mkdtemp(resolve(tmpdir(), 'pluxum-plugins-'))
	cleanups.push(() => rm(pluginsDir, { recursive: true, force: true }))
	EVENTS.length = 0
	clock = NOW
})
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).toReversed()) {
		// oxlint-disable-next-line no-await-in-loop -- runtimes close before their files go
		await cleanup()
	}
})

describe('PluginInstallService with a database', () => {
	let db: RuntimeDatabase
	beforeAll(async () => {
		db = await createPgliteRuntimeDatabase()
	})
	afterAll(() => db.close())

	const tables = async () =>
		(
			await db.execute(
				`SELECT "table_name" FROM information_schema.tables WHERE "table_schema" = 'plugin_hello' ORDER BY 1`,
			)
		).rows.map((row) => row.table_name)

	it('installs, survives a restart, upgrades, recovers, rolls back, and uninstalls', async () => {
		const name = publish({ version: '1.0.0' })
		const first = boot({ db })
		const staged = await first.service.stageFromNpm({ name })
		expect(staged.review).toMatchObject({ id: 'hello', version: '1.0.0', publisher: 'alice' })
		expect(EVENTS).toEqual([])
		await first.service.confirmInstall({
			reviewId: staged.reviewId,
			reviewDigest: staged.reviewDigest,
			sessionId: SESSION,
			actorId: 'admin',
		})
		expect(EVENTS).toEqual(['import hello@1.0.0', 'start hello@1.0.0'])
		expect(first.runtime.getState('hello')).toMatchObject({ status: 'running', source: 'external' })
		expect(await dirs()).toEqual(['.staging', 'hello@1.0.0'])
		expect(await stagedDirs()).toEqual([])
		await first.runtime.close()

		// A new process finds the plugin again.
		const { runtime, service, install, store } = boot({ db })
		expect(await service.loadInstalled()).toEqual({ loaded: ['hello'], failed: [], skipped: [] })
		await runtime.startAll()
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.0.0' })

		// The first release with migrations.
		const migrations = { '0001_notes.sql': 'CREATE TABLE "plugin_hello"."notes" ("id" int);' }
		publish({ version: '1.1.0', migrations })
		await install(name)
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.1.0' })
		expect(await tables()).toEqual(['notes'])

		// An upgrade that migrates but does not start: the old code comes back, the new table stays.
		publish({
			version: '1.2.0',
			migrations: {
				...migrations,
				'0002_tags.sql': 'CREATE TABLE "plugin_hello"."tags" ("id" int);',
			},
			setup: `throw new Error('boom')`,
		})
		await expect(install(name)).rejects.toMatchObject({
			code: 'ACTIVATION_FAILED',
			message: expect.stringContaining('boom'),
		})
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.1.0' })
		expect(await store.getPlugin('hello')).toMatchObject({ version: '1.1.0', status: 'active' })
		expect((await store.listVersions('hello')).map((v) => [v.version, v.active])).toEqual([
			['1.1.0', true],
			['1.0.0', false],
		])
		expect(await tables()).toEqual(['notes', 'tags'])
		expect(await dirs()).toEqual(['.staging', 'hello@1.0.0', 'hello@1.1.0'])

		// Broken SQL never reaches the import.
		publish({ version: '1.3.0', migrations: { ...migrations, '0003_bad.sql': 'NOT SQL;' } })
		await expect(install(name)).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
		expect(EVENTS).not.toContain('import hello@1.3.0')
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.1.0' })

		// Back to the release without migrations, forward again, then away.
		const change = { pluginId: 'hello', sessionId: SESSION, actorId: 'admin' }
		await service.rollback({ ...change, targetVersion: '1.0.0' })
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.0.0' })
		await service.rollback({ ...change, targetVersion: '1.1.0' })
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.1.0' })
		await service.uninstall(change)
		expect(runtime.getState('hello')).toBeUndefined()
		expect(await store.getPlugin('hello')).toBeNull()
		expect(await dirs()).toEqual(['.staging'])
		expect(await tables()).toEqual(['notes', 'tags'])

		const audit = await runtime.getAuditStore().list({ targetId: 'hello' })
		expect(audit.entries.map((entry) => entry.action).toReversed()).toEqual([
			'plugin.install',
			'plugin.upgrade',
			'plugin.upgrade_failed',
			'plugin.upgrade_failed',
			'plugin.rollback',
			'plugin.rollback',
			'plugin.uninstall',
		])
	})
})

describe('PluginInstallService', () => {
	it('refuses a tarball that does not match its hash or its registry entry', async () => {
		const { service } = boot()
		const tampered = publish({
			id: 'tampered',
			publish: { integrity: `sha512-${Buffer.alloc(64).toString('base64')}` },
		})
		await expect(service.stageFromNpm({ name: tampered })).rejects.toMatchObject({
			code: 'INTEGRITY_MISMATCH',
		})
		const renamed = publish({ id: 'renamed', packageJson: { name: 'something-else' } })
		await expect(service.stageFromNpm({ name: renamed })).rejects.toMatchObject({
			code: 'MANIFEST_MISMATCH',
		})
		const plain = publish({ id: 'plain', packageJson: { pluxum: undefined } })
		await expect(service.stageFromNpm({ name: plain })).rejects.toMatchObject({
			code: 'ARCHIVE_REJECTED',
		})
		expect(await stagedDirs()).toEqual([])
	})

	it('refuses plugins built for another plugin API', async () => {
		const { service } = boot()
		for (const engine of ['^2.0.0', 'nonsense', null]) {
			const name = publish({ id: 'engine', engine })
			// oxlint-disable-next-line no-await-in-loop -- each case republishes the package
			await expect(service.stageFromNpm({ name })).rejects.toMatchObject({
				code: 'ENGINE_INCOMPATIBLE',
			})
		}
	})

	it('needs sudo and the review the admin saw', async () => {
		const { runtime, service } = boot()
		const staged = await service.stageFromNpm({ name: publish() })
		const input = { reviewId: staged.reviewId, reviewDigest: staged.reviewDigest }
		await expect(service.confirmInstall({ ...input, sessionId: 'other' })).rejects.toBeInstanceOf(
			SudoRequiredError,
		)
		await expect(
			service.confirmInstall({ ...input, reviewDigest: 'x', sessionId: SESSION }),
		).rejects.toMatchObject({ code: 'INVALID_REVIEW' })
		await service.discardReview(staged.reviewId)
		await expect(service.confirmInstall({ ...input, sessionId: SESSION })).rejects.toMatchObject({
			code: 'INVALID_REVIEW',
		})
		expect(await stagedDirs()).toEqual([])
		expect(runtime.list()).toEqual([])
	})

	it('keeps the review confirmable after a cooldown or destructive SQL refusal', async () => {
		const { runtime, service } = boot()
		const name = publish({
			migrations: { '0001_drop.sql': 'DROP TABLE "x";' },
			publish: { publishedAt: null },
		})
		const staged = await service.stageFromNpm({ name })
		const input = {
			reviewId: staged.reviewId,
			reviewDigest: staged.reviewDigest,
			sessionId: SESSION,
		}
		await expect(service.confirmInstall(input)).rejects.toMatchObject({ code: 'COOLDOWN_BLOCKED' })
		await expect(
			service.confirmInstall({ ...input, overrideCooldown: true }),
		).rejects.toMatchObject({ code: 'DESTRUCTIVE_SQL_UNCONFIRMED' })
		await service.confirmInstall({
			...input,
			overrideCooldown: true,
			acknowledgeDestructiveSql: true,
		})
		expect(runtime.getState('hello')?.status).toBe('running')
	})

	it('notices edited JavaScript and leaves the running version alone', async () => {
		const { runtime, service, install } = boot()
		const name = publish({ version: '1.0.0' })
		await install(name)
		publish({ version: '1.1.0' })
		const staged = await service.stageFromNpm({ name })
		await writeFile(resolve(staged.review.pluginDir, 'dist/server.mjs'), 'export default 1')
		EVENTS.length = 0
		await expect(
			service.confirmInstall({
				reviewId: staged.reviewId,
				reviewDigest: staged.reviewDigest,
				sessionId: SESSION,
			}),
		).rejects.toMatchObject({ code: 'STAGED_FILES_CHANGED' })
		expect(EVENTS).toEqual([])
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.0.0' })
	})

	it('protects built-in IDs, the original package, and versions already on the host', async () => {
		const { runtime, service, install } = boot()
		runtime.registerBuiltIn(serviceUser('core', {}))
		await expect(
			service.stageFromNpm({ name: publish({ id: 'core', name: 'fake-core' }) }),
		).rejects.toMatchObject({ code: 'PLUGIN_ID_CONFLICT' })

		const name = publish({ version: '1.1.0' })
		await install(name)
		await expect(
			service.stageFromNpm({ name: publish({ name: 'hello-fork', version: '2.0.0' }) }),
		).rejects.toMatchObject({ code: 'SOURCE_MISMATCH' })
		await expect(service.stageFromNpm({ name })).rejects.toMatchObject({
			code: 'VERSION_ALREADY_INSTALLED',
		})
		publish({ version: '1.0.0' })
		await expect(service.stageFromNpm({ name })).rejects.toMatchObject({
			code: 'DOWNGRADE_BLOCKED',
		})
	})

	it('checks services before it stops or migrates anything', async () => {
		const { runtime, install } = boot()
		await expect(install(publish({ id: 'needy', inject: ['absent'] }))).rejects.toMatchObject({
			code: 'MISSING_SERVICES',
		})
		await install(publish({ id: 'one', provides: 'greeter' }))
		await expect(install(publish({ id: 'two', provides: 'greeter' }))).rejects.toMatchObject({
			code: 'SERVICE_CONFLICT',
		})
		expect(runtime.list().map((plugin) => plugin.id)).toEqual(['one'])
	})

	it('restarts dependents around upgrades and leaves nothing of a failed first install', async () => {
		const { runtime, service, install, store } = boot()
		runtime.registerBuiltIn(serviceUser('maybe', { optional: ['greeter'] }))
		await runtime.startAll()

		const broken = publish({ id: 'broken', provides: 'greeter', setup: 'throw new Error("no")' })
		await expect(install(broken)).rejects.toMatchObject({ code: 'ACTIVATION_FAILED' })
		expect(runtime.getState('broken')).toBeUndefined()
		expect(runtime.getServiceProvider('greeter')).toBeUndefined()
		expect(runtime.getState('maybe')?.status).toBe('running')
		expect(await store.getPlugin('broken')).toBeNull()
		expect(await dirs()).toEqual(['.staging'])

		const name = publish({ provides: 'greeter' })
		await install(name)
		runtime.registerBuiltIn(serviceUser('strict', { inject: ['greeter'] }))
		await runtime.start('strict')
		EVENTS.length = 0
		publish({ version: '1.1.0', provides: 'greeter' })
		await install(name)
		expect(EVENTS.indexOf('stop strict')).toBeLessThan(EVENTS.indexOf('stop hello@1.0.0'))
		expect(EVENTS.indexOf('start strict')).toBeGreaterThan(EVENTS.indexOf('start hello@1.1.0'))
		expect(runtime.getService('greeter')).toMatchObject({ version: '1.1.0' })
		expect(runtime.getState('maybe')?.status).toBe('running')

		await service.uninstall({ pluginId: 'hello', sessionId: SESSION })
		expect(runtime.getState('strict')?.status).toBe('missing-deps')
		expect(runtime.getState('maybe')?.status).toBe('running')
		publish({ version: '1.2.0', provides: 'greeter' })
		await install(name)
		expect(runtime.getState('strict')?.status).toBe('running')
	})

	it('puts the old version back when the new one cannot be recorded', async () => {
		class FlakyStore extends MemoryPluginRegistryStore {
			broken = false
			override async recordVersion(
				...args: Parameters<MemoryPluginRegistryStore['recordVersion']>
			) {
				if (this.broken) throw new Error('database is down')
				return super.recordVersion(...args)
			}
		}
		const store = new FlakyStore()
		const { runtime, install } = boot({ registryStore: store })
		const name = publish({ version: '1.0.0' })
		await install(name)
		publish({ version: '1.1.0' })
		store.broken = true
		await expect(install(name)).rejects.toThrow('database is down')
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.0.0' })
		expect(await store.getPlugin('hello')).toMatchObject({ version: '1.0.0' })
		expect(await dirs()).toEqual(['.staging', 'hello@1.0.0'])
	})

	it('upgrades a disabled plugin without starting it', async () => {
		const { runtime, install, store } = boot()
		const name = publish({ version: '1.0.0' })
		await install(name)
		await runtime.disablePlugin('hello')
		publish({ version: '1.1.0' })
		await install(name)
		expect(runtime.getState('hello')).toMatchObject({ status: 'stopped', version: '1.1.0' })
		expect(await store.getPlugin('hello')).toMatchObject({ enabled: false, version: '1.1.0' })
		expect(EVENTS).not.toContain('start hello@1.1.0')
		await runtime.enablePlugin('hello')
		expect(runtime.getState('hello')?.status).toBe('running')
	})

	it('boots without a plugin whose files are gone, and loads none in safe mode', async () => {
		const registryStore = new MemoryPluginRegistryStore()
		const first = boot({ registryStore })
		await first.install(publish({ id: 'lost' }))
		await first.install(publish({ id: 'kept' }))
		await first.runtime.close()
		await rm(resolve(pluginsDir, 'lost@1.0.0'), { recursive: true })

		const second = boot({ registryStore })
		expect(await second.service.loadInstalled()).toEqual({
			loaded: ['kept'],
			failed: ['lost'],
			skipped: [],
		})
		expect(await registryStore.getPlugin('lost')).toMatchObject({ status: 'failed' })

		EVENTS.length = 0
		const safe = boot({ registryStore, safeMode: true })
		expect((await safe.service.loadInstalled()).skipped).toEqual(['kept', 'lost'])
		await expect(safe.install(publish({ id: 'new' }))).rejects.toMatchObject({ code: 'SAFE_MODE' })
		await safe.service.uninstall({ pluginId: 'kept', sessionId: SESSION })
		expect(await registryStore.getPlugin('kept')).toBeNull()
		expect(EVENTS).toEqual([])
	})

	it('asks for a restart instead of running old code of a republished version', async () => {
		const { service, install } = boot()
		const name = publish({ id: 'again' })
		await install(name)
		await service.uninstall({ pluginId: 'again', sessionId: SESSION })
		publish({ id: 'again', setup: '// different' })
		await expect(install(name)).rejects.toMatchObject({ code: 'RESTART_REQUIRED' })
	})
})

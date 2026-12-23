import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import * as sdk from '@pluxum/sdk'
import type { Services } from '@pluxum/sdk'
import pino from 'pino'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPgliteRuntimeDatabase, type RuntimeDatabase } from '../src/db/driver.ts'
import { MemoryPluginRegistryStore } from '../src/installer/registry-store.ts'
import { PluginInstallService, type PluginInstallServiceOptions } from '../src/installer/service.ts'
import { SudoRequiredError } from '../src/installer/sudo.ts'
import { PluxumRuntime, type PluxumRuntimeOptions } from '../src/lifecycle/container.ts'
import {
	packTgz,
	startFakeNpmRegistry,
	type FakeNpmRegistry,
	type PublishOptions,
	sha512Sri,
} from './helpers/npm-fixture.ts'
import { advisory, startFakeMarket, type FakeMarket } from './helpers/safety-fixture.ts'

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

function boot(
	options: PluxumRuntimeOptions = {},
	serviceOptions: Partial<PluginInstallServiceOptions> = {},
) {
	const runtime = new PluxumRuntime({ logger: pino({ level: 'silent' }), ...options })
	cleanups.push(() => runtime.close())
	runtime.getSudo().grant(SESSION, 'password', NOW)
	const service = new PluginInstallService({
		runtime,
		pluginsDir,
		registry: registry.url,
		// Audit entries sort by time, so no two calls see the same one.
		now: () => (clock += 1),
		...serviceOptions,
	})
	const install = async (
		name: string,
		version?: string,
		acknowledgeOriginChange = false,
		acknowledgeDestructiveSql = false,
	) => {
		const staged = await service.stageFromNpm({ name, version })
		return service.confirmInstall({
			reviewId: staged.reviewId,
			reviewDigest: staged.reviewDigest,
			sessionId: SESSION,
			actorId: 'admin',
			acknowledgeOriginChange,
			acknowledgeDestructiveSql,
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

	it('keeps where each version came from', async () => {
		const { install, store } = boot({ db })
		await install(publish({ id: 'kept', publish: { publisher: 'alice' } }))
		expect(await store.getVersion('kept', '1.0.0')).toMatchObject({
			origin: { publisher: 'alice', repository: null },
		})
		await store.deletePlugin('kept')
	})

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
		expect(await service.loadInstalled()).toMatchObject({ loaded: ['hello'], failed: [] })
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
		// A statement the scan does not know is put in front of the admin first.
		await expect(install(name)).rejects.toMatchObject({ code: 'DESTRUCTIVE_SQL_UNCONFIRMED' })
		await expect(install(name, undefined, false, true)).rejects.toMatchObject({
			code: 'MIGRATION_FAILED',
		})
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
			quarantined: [],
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

const identity = (id: string) => ({
	issuer: 'https://token.actions.githubusercontent.com',
	subject: 'https://github.com/acme/hello/.github/workflows/release.yml@refs/heads/main',
	repository: { url: 'https://github.com/acme/hello', id, ownerId: '7' },
})

const verifySigstore = async (bundle: unknown) =>
	identity(String(Reflect.get(Object(bundle), 'repositoryId')))

describe('upgrades from somewhere else', () => {
	const predicateType = 'https://slsa.dev/provenance/v1'

	/** The repository ID is what the stubbed verification reads back out of the bundle. */
	function attestationsFor(name: string, tarball: Buffer, repositoryId: string) {
		const sha512 = Buffer.from(sha512Sri(tarball).slice('sha512-'.length), 'base64').toString('hex')
		const statement = {
			predicateType,
			subject: [{ name: `pkg:npm/${name}@1.0.0`, digest: { sha512 } }],
		}
		return [
			{
				predicateType,
				bundle: {
					repositoryId,
					verificationMaterial: {},
					dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') },
				},
			},
		]
	}

	it('needs consent when another repository or account made it, and says so in the audit log', async () => {
		const { runtime, service, install, store } = boot({}, { verifySigstore })
		const name = 'pluxum-plugin-hello'
		const release = (version: string, repositoryId: string | null, publisher = 'alice') => {
			const tarball = packTgz([
				{
					path: 'package/package.json',
					content: JSON.stringify({
						name,
						version,
						type: 'module',
						pluxum: { id: 'hello', engine: '^1.0.0' },
					}),
				},
				{
					path: 'package/dist/server.mjs',
					content: `const { sdk } = globalThis.pluxumInstallTest
export default class extends sdk.definePlugin({ id: 'hello' }) { setup() {} }
`,
				},
			])
			const attestations =
				repositoryId === null
					? undefined
					: JSON.parse(
							JSON.stringify(attestationsFor(name, tarball, repositoryId)).replace(
								/"payload":"([^"]+)"/,
								(_match, payload: string) =>
									`"payload":"${Buffer.from(
										Buffer.from(payload, 'base64').toString().replace('@1.0.0', `@${version}`),
									).toString('base64')}"`,
							),
						)
			registry.publish(name, version, tarball, { attestations, publisher })
		}

		release('1.0.0', '1')
		await install(name)
		expect(await store.getVersion('hello', '1.0.0')).toMatchObject({
			origin: { publisher: 'alice', repository: { id: '1' } },
		})

		// The same repository: nothing to ask, whoever published.
		release('1.1.0', '1', 'bob')
		await install(name)

		release('1.2.0', '2')
		const staged = await service.stageFromNpm({ name })
		expect((await service.getPendingInstall(staged.reviewId)).originChanges).toMatchObject([
			{ kind: 'repository-changed' },
			{ kind: 'publisher-changed', previous: 'bob', current: 'alice' },
		])
		await expect(install(name)).rejects.toMatchObject({ code: 'ORIGIN_CHANGE_UNCONFIRMED' })
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.1.0' })
		await install(name, undefined, true)
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.2.0' })
		const audit = await runtime.getAuditStore().list({ action: 'plugin.upgrade' })
		expect(audit.entries.map((entry) => entry.detail?.acknowledgeOriginChange)).toEqual([
			true,
			false,
		])

		release('1.3.0', null)
		await expect(install(name)).rejects.toMatchObject({
			code: 'ORIGIN_CHANGE_UNCONFIRMED',
			details: { changes: [{ kind: 'provenance-lost' }] },
		})
	})
})

const recall = (fields: Readonly<Record<string, unknown>> = {}) =>
	advisory({ package: 'pluxum-plugin-hello', versions: '1.0.0', ...fields })
const auditOf = async (runtime: PluxumRuntime) =>
	(await runtime.getAuditStore().list({ targetId: 'hello' })).entries
		.map((entry) => entry.action)
		.toReversed()

const reviewed = (integrity: string) => [
	{ package: 'pluxum-plugin-good', version: '1.0.0', integrity },
]

describe('recalls', () => {
	let market: FakeMarket
	beforeEach(async () => {
		market = await startFakeMarket()
	})
	afterEach(() => market.close())

	const bootWithList = (options: PluxumRuntimeOptions = {}) =>
		boot(options, { safetyList: market.source })
	it('stops a running plugin, keeps it from booting, and brings it back when withdrawn', async () => {
		await market.publish({ sequence: 1 })
		const registryStore = new MemoryPluginRegistryStore()
		const { runtime, service, install, store } = bootWithList({ registryStore })
		runtime.registerBuiltIn(serviceUser('strict', { inject: ['greeter'] }))
		await runtime.startAll()
		await install(publish({ provides: 'greeter' }))
		expect(runtime.getState('strict')?.status).toBe('running')

		await market.publish({ sequence: 2, advisories: [recall()] })
		await service.checkSafety()
		expect(EVENTS.slice(-2)).toEqual(['stop strict', 'stop hello@1.0.0'])
		expect(runtime.getState('hello')).toBeUndefined()
		expect(runtime.getState('strict')?.status).toBe('missing-deps')
		expect(await store.getPlugin('hello')).toMatchObject({ status: 'quarantined', enabled: true })
		expect((await service.listInstalled())[0]?.advisories).toMatchObject([{ id: 'PXA-1' }])
		// Told once, however often it is checked.
		await service.checkSafety()
		expect(await auditOf(runtime)).toEqual(['plugin.install', 'plugin.quarantine'])

		// A restart without the market: the kept list still holds, and the code is not even imported.
		market.serve(null)
		const next = bootWithList({ registryStore })
		const load = vi.spyOn(next.runtime, 'loadExternal')
		expect(await next.service.loadInstalled()).toMatchObject({
			loaded: [],
			quarantined: ['hello'],
		})
		expect(load).not.toHaveBeenCalled()

		await market.publish({ sequence: 3 })
		await service.checkSafety()
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.0.0' })
		expect(runtime.getState('strict')?.status).toBe('running')
		expect(await store.getPlugin('hello')).toMatchObject({ status: 'active' })
		expect((await auditOf(runtime)).at(-1)).toBe('plugin.release')
	})

	it('learns of a recall before it imports anything at boot', async () => {
		const registryStore = new MemoryPluginRegistryStore()
		const first = bootWithList({ registryStore })
		await first.install(publish())
		await first.runtime.close()

		await market.publish({ sequence: 1, advisories: [recall()] })
		const { runtime, service } = bootWithList({ registryStore })
		const load = vi.spyOn(runtime, 'loadExternal')
		expect(await service.loadInstalled()).toMatchObject({ quarantined: ['hello'] })
		expect(load).not.toHaveBeenCalled()
	})

	it('leaves a quarantined plugin by upgrading, not by going back to a recalled version', async () => {
		await market.publish({ sequence: 1 })
		const { runtime, service, install, store } = bootWithList()
		const name = publish({ version: '0.9.0' })
		await install(name)
		publish({ version: '1.0.0' })
		await install(name)
		await market.publish({
			sequence: 2,
			advisories: [recall(), recall({ id: 'PXA-2', versions: '0.9.0', level: 'blocked' })],
		})
		await service.checkSafety()
		await expect(
			service.rollback({ pluginId: 'hello', targetVersion: '0.9.0', sessionId: SESSION }),
		).rejects.toMatchObject({ code: 'ADVISORY_BLOCKED' })

		publish({ version: '1.0.1' })
		await install(name)
		expect(runtime.getState('hello')).toMatchObject({ status: 'running', version: '1.0.1' })
		expect(await store.getPlugin('hello')).toMatchObject({ status: 'active' })
	})

	it('refuses to install a recalled version, also one recalled after its review', async () => {
		await market.publish({ sequence: 1 })
		const { runtime, service } = bootWithList()
		const name = publish()
		await service.checkSafety()
		const staged = await service.stageFromNpm({ name })
		await market.publish({ sequence: 2, advisories: [recall({ level: 'blocked' })] })
		await service.checkSafety()
		const blocked = { code: 'ADVISORY_BLOCKED', message: expect.stringContaining('Steals tokens') }
		await expect(
			service.confirmInstall({
				reviewId: staged.reviewId,
				reviewDigest: staged.reviewDigest,
				sessionId: SESSION,
			}),
		).rejects.toMatchObject(blocked)
		await expect(service.stageFromNpm({ name })).rejects.toMatchObject(blocked)
		expect(EVENTS).toEqual([])
		expect(runtime.getState('hello')).toBeUndefined()
	})

	it('only warns about milder recalls, and about malicious ones when told to', async () => {
		await market.publish({ sequence: 1, advisories: [recall({ level: 'vulnerable' })] })
		const { runtime, service, install, store } = bootWithList()
		await service.checkSafety()
		const name = publish()
		const staged = await service.stageFromNpm({ name })
		expect((await service.getPendingInstall(staged.reviewId)).advisories).toHaveLength(1)
		await install(name)
		await service.checkSafety()
		expect(runtime.getState('hello')?.status).toBe('running')

		await expect(
			service.setAutoDisable({ enabled: false, sessionId: 'someone-else' }),
		).rejects.toBeInstanceOf(SudoRequiredError)
		await service.setAutoDisable({ enabled: false, sessionId: SESSION, actorId: 'admin' })
		await market.publish({ sequence: 2, advisories: [recall()] })
		expect(await service.checkSafety()).toMatchObject({ sequence: 2, autoDisable: false })
		expect(runtime.getState('hello')?.status).toBe('running')

		await service.setAutoDisable({ enabled: true, sessionId: SESSION })
		expect(runtime.getState('hello')).toBeUndefined()
		await service.setAutoDisable({ enabled: false, sessionId: SESSION })
		expect(runtime.getState('hello')?.status).toBe('running')
		expect(await store.getPlugin('hello')).toMatchObject({ status: 'active' })
	})

	it('marks exactly the reviewed tarball', async () => {
		const tarball = packTgz([
			{
				path: 'package/package.json',
				content: JSON.stringify({
					name: 'pluxum-plugin-good',
					version: '1.0.0',
					type: 'module',
					pluxum: { id: 'good', engine: '^1.0.0' },
				}),
			},
			{ path: 'package/dist/server.mjs', content: '' },
		])
		registry.publish('pluxum-plugin-good', '1.0.0', tarball)
		const { service } = bootWithList()
		const stage = async () =>
			(await service.stageFromNpm({ name: 'pluxum-plugin-good' })).review.marketReviewed
		await market.publish({ sequence: 1, reviewed: reviewed('sha512-other') })
		await service.checkSafety()
		expect(await stage()).toBe(false)
		await market.publish({ sequence: 2, reviewed: reviewed(sha512Sri(tarball)) })
		await service.checkSafety()
		expect(await stage()).toBe(true)
	})

	it('checks on its own from the start until it is told to stop', async () => {
		await market.publish({ sequence: 1 })
		const { service } = bootWithList()
		const stop = service.startSafetyChecks()
		await vi.waitFor(async () =>
			expect(await service.getSafetyStatus()).toMatchObject({ sequence: 1 }),
		)
		stop()
		expect(await boot().service.getSafetyStatus()).toBeNull()
	})
})

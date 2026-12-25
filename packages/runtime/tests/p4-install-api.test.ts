import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import * as sdk from '@pluxum/sdk'
import pino from 'pino'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createPgliteRuntimeDatabase, type RuntimeDatabase } from '../src/db/driver.ts'
import { createPluxumHttpApp } from '../src/http/index.ts'
import { PluginInstallService } from '../src/installer/service.ts'
import type { SafetyListSource } from '../src/installer/safety-list.ts'
import { PluxumRuntime, type PluxumRuntimeOptions } from '../src/lifecycle/container.ts'
import {
	packTgz,
	startFakeNpmRegistry,
	type FakeNpmRegistry,
	type PublishOptions,
} from './helpers/npm-fixture.ts'
import { advisory, startFakeMarket } from './helpers/safety-fixture.ts'

const SESSION = 'admin-session'
const NAME = 'pluxum-plugin-greeter'
const PLUGINS = '/api/forum/admin/plugins'
const REVIEWS = '/api/forum/admin/plugin-reviews'

// Plugin files run outside the test bundle, so they take the SDK instance under test from here.
Reflect.set(globalThis, 'pluxumInstallApiTest', { sdk })

let registry: FakeNpmRegistry
let db: RuntimeDatabase
let pluginsDir: string
const runtimes: PluxumRuntime[] = []

function publish(
	version: string,
	options: PublishOptions & { migrations?: Record<string, string>; body?: string } = {},
): void {
	registry.publish(
		NAME,
		version,
		packTgz([
			{
				path: 'package/package.json',
				content: JSON.stringify({
					name: NAME,
					version,
					type: 'module',
					pluxum: {
						id: 'greeter',
						engine: '^1.0.0',
						title: { 'zh-CN': '问候', en: 'Greeter' },
						capabilities: { database: true, network: ['api.example.com'] },
					},
				}),
			},
			{
				path: 'package/dist/server.mjs',
				content: `const { sdk } = globalThis.pluxumInstallApiTest
export default class extends sdk.definePlugin({ id: 'greeter' }) {
	setup() { ${options.body ?? ''} }
}
`,
			},
			...Object.entries(options.migrations ?? {}).map(([file, content]) => ({
				path: `package/migrations/${file}`,
				content,
			})),
		]),
		options,
	)
}

function boot(
	options: PluxumRuntimeOptions = {},
	safetyList?: SafetyListSource,
	marketUrl?: string,
) {
	const runtime = new PluxumRuntime({ db, logger: pino({ level: 'silent' }), ...options })
	runtimes.push(runtime)
	const installer = new PluginInstallService({
		runtime,
		pluginsDir,
		registry: registry.url,
		safetyList,
	})
	const { app } = createPluxumHttpApp({
		runtime,
		installer,
		marketUrl,
		allowsOrigin: () => true,
		authorizeAdminActor: (request) => request.headers.get('x-admin'),
		getAdminSessionId: () => SESSION,
	})
	const call = async (method: string, path: string, body?: unknown, admin = 'admin') => {
		const response = await app.request(path, {
			method,
			headers: { 'content-type': 'application/json', ...(admin ? { 'x-admin': admin } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
		})
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every route answers with JSON
		return { status: response.status, body: (await response.json()) as Record<string, any> }
	}
	return { runtime, installer, call, sudo: () => runtime.getSudo().grant(SESSION, 'password') }
}

type Host = ReturnType<typeof boot>

async function install(host: Host, extra: Record<string, unknown> = {}, version?: string) {
	const review = await host.call('POST', REVIEWS, { name: NAME, version })
	expect(review.status).toBe(201)
	return host.call('POST', `${REVIEWS}/${review.body.reviewId}/confirm`, {
		reviewDigest: review.body.reviewDigest,
		...extra,
	})
}

const greeterOf = async (host: Host) =>
	(await host.call('GET', PLUGINS)).body.plugins.find(
		(plugin: { id: string }) => plugin.id === 'greeter',
	)

beforeAll(async () => {
	registry = await startFakeNpmRegistry()
})
afterAll(() => registry.close())
beforeEach(async () => {
	db = await createPgliteRuntimeDatabase()
	pluginsDir = await mkdtemp(resolve(tmpdir(), 'pluxum-api-plugins-'))
})
afterEach(async () => {
	await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()))
	await db.close()
	await rm(pluginsDir, { recursive: true, force: true })
})

describe('plugin install admin API', () => {
	it('reviews, installs, upgrades, switches back, and uninstalls', async () => {
		const host = boot()
		const create = { '0001_notes.sql': 'CREATE TABLE "plugin_greeter"."notes" ("id" int);' }
		publish('1.0.0', { migrations: create })

		const review = await host.call('POST', REVIEWS, { name: NAME })
		expect(review.status).toBe(201)
		expect(review.body).toMatchObject({
			id: 'greeter',
			packageName: NAME,
			version: '1.0.0',
			installedVersion: null,
			publisher: 'alice',
			title: { en: 'Greeter' },
			capabilities: { database: true, network: ['api.example.com'] },
			cooldownBlocked: false,
			hasDestructiveSql: false,
			migrations: [{ filename: '0001_notes.sql', sql: create['0001_notes.sql'], applied: false }],
		})
		expect(review.body).not.toHaveProperty('provenance')
		expect(JSON.stringify(review.body)).not.toContain(pluginsDir)
		// The page can be opened again, e.g. after signing in with the identity provider.
		expect((await host.call('GET', `${REVIEWS}/${review.body.reviewId}`)).body).toEqual(review.body)

		const confirm = `${REVIEWS}/${review.body.reviewId}/confirm`
		expect(await host.call('POST', confirm, {})).toMatchObject({ status: 400 })
		const { reviewDigest } = review.body
		expect(await host.call('POST', confirm, { reviewDigest })).toMatchObject({
			status: 403,
			body: { error: { code: 'SUDO_REQUIRED' } },
		})
		host.sudo()
		expect(await host.call('POST', confirm, { reviewDigest })).toMatchObject({
			status: 200,
			body: { action: 'plugin.install', pluginId: 'greeter', previousVersion: null },
		})
		expect(await greeterOf(host)).toMatchObject({
			status: 'running',
			source: 'external',
			loaded: true,
			installed: { packageName: NAME, title: { en: 'Greeter' }, versions: [{ version: '1.0.0' }] },
		})

		publish('1.10.0', {
			migrations: {
				...create,
				'0002_drop.sql': '-- cleanup\nDROP TABLE\n"plugin_greeter"."notes";\n',
			},
		})
		const upgrade = await host.call('POST', REVIEWS, { name: NAME })
		expect(upgrade.body).toMatchObject({
			installedVersion: '1.0.0',
			hasDestructiveSql: true,
			migrations: [
				{ filename: '0001_notes.sql', applied: true, destructiveFindings: [] },
				{
					filename: '0002_drop.sql',
					applied: false,
					destructiveFindings: [{ kind: 'drop-table', line: 2, endLine: 3 }],
				},
			],
		})
		expect(await install(host)).toMatchObject({
			status: 409,
			body: { error: { code: 'DESTRUCTIVE_SQL_UNCONFIRMED' } },
		})
		expect(await install(host, { acknowledgeDestructiveSql: true })).toMatchObject({
			status: 200,
			body: { action: 'plugin.upgrade', previousVersion: '1.0.0', version: '1.10.0' },
		})

		expect(
			await host.call('POST', `${PLUGINS}/greeter/rollback`, { version: '1.0.0' }),
		).toMatchObject({ status: 200, body: { version: '1.0.0', previousVersion: '1.10.0' } })
		expect((await greeterOf(host)).installed.versions).toMatchObject([
			{ version: '1.10.0', active: false },
			{ version: '1.0.0', active: true },
		])

		expect(await host.call('DELETE', `${PLUGINS}/greeter`)).toMatchObject({ status: 200 })
		expect(await greeterOf(host)).toBeUndefined()
		const audit = await host.call('GET', '/api/forum/admin/audit?targetType=plugin')
		expect(
			audit.body.items.map((entry: { action: string; actorId: string }) => [
				entry.action,
				entry.actorId,
			]),
		).toEqual([
			['plugin.uninstall', 'admin'],
			['plugin.rollback', 'admin'],
			['plugin.upgrade', 'admin'],
			['plugin.install', 'admin'],
		])
	})

	it('blocks a fresh release until the admin overrides the waiting period', async () => {
		const host = boot()
		host.sudo()
		publish('1.0.0', { publishedAt: new Date().toISOString() })
		expect(await install(host)).toMatchObject({
			status: 409,
			body: { error: { code: 'COOLDOWN_BLOCKED' } },
		})
		expect(await install(host, { overrideCooldown: true })).toMatchObject({ status: 200 })
	})

	it('turns installer errors into responses and forgets discarded reviews', async () => {
		const host = boot()
		publish('1.0.0')
		expect(await host.call('POST', REVIEWS, { name: '../evil' })).toMatchObject({
			status: 400,
			body: { error: { code: 'INVALID_PACKAGE_SPEC' } },
		})
		expect(await host.call('POST', REVIEWS, { name: 'no-such-plugin' })).toMatchObject({
			status: 404,
			body: { error: { code: 'PACKAGE_NOT_FOUND' } },
		})
		expect(await host.call('POST', REVIEWS, {})).toMatchObject({ status: 400 })

		const review = await host.call('POST', REVIEWS, { name: NAME, version: '1.0.0' })
		const path = `${REVIEWS}/${review.body.reviewId}`
		expect(await host.call('DELETE', path)).toMatchObject({ status: 200 })
		expect(await host.call('GET', path)).toMatchObject({
			status: 400,
			body: { error: { code: 'INVALID_REVIEW' } },
		})
		host.sudo()
		expect(await host.call('DELETE', `${PLUGINS}/greeter`)).toMatchObject({
			status: 404,
			body: { error: { code: 'UNKNOWN_VERSION' } },
		})
	})

	it('is closed to everyone but admins, and answers 501 without an installer', async () => {
		const host = boot()
		const denied = await Promise.all([
			host.call('POST', REVIEWS, { name: NAME }, ''),
			host.call('GET', `${REVIEWS}/x`, undefined, ''),
			host.call('POST', `${REVIEWS}/x/confirm`, {}, ''),
			host.call('POST', `${PLUGINS}/greeter/rollback`, {}, ''),
			host.call('DELETE', `${PLUGINS}/greeter`, undefined, ''),
		])
		expect(denied.map(({ status }) => status)).toEqual([403, 403, 403, 403, 403])

		const { app } = createPluxumHttpApp({
			runtime: host.runtime,
			allowsOrigin: () => true,
			authorizeAdmin: () => true,
		})
		expect((await app.request(REVIEWS, { method: 'POST' })).status).toBe(501)
		expect(await (await app.request(PLUGINS)).json()).toMatchObject({ installAvailable: false })
	})

	it('lists an installed plugin that is not loaded, so it can still be removed', async () => {
		const first = boot()
		first.sudo()
		publish('1.0.0')
		await install(first)
		await runtimes.pop()?.close()

		const safe = boot({ safeMode: true })
		await safe.installer.loadInstalled()
		expect(await greeterOf(safe)).toMatchObject({
			status: 'stopped',
			safeMode: true,
			loaded: false,
		})

		await rm(resolve(pluginsDir, 'greeter@1.0.0'), { recursive: true })
		const broken = boot()
		expect(await broken.installer.loadInstalled()).toMatchObject({ failed: ['greeter'] })
		expect(await greeterOf(broken)).toMatchObject({ status: 'failed', loaded: false })
		expect((await broken.call('GET', '/api/forum/admin/overview')).body.health).toBe('degraded')
		broken.sudo()
		expect(await broken.call('DELETE', `${PLUGINS}/greeter`)).toMatchObject({ status: 200 })
		expect(await greeterOf(broken)).toBeUndefined()
	})

	it('asks for consent when an upgrade was published by someone else', async () => {
		const host = boot()
		host.sudo()
		publish('1.0.0')
		await install(host)
		publish('1.1.0', { publisher: 'mallory' })
		const review = await host.call('POST', REVIEWS, { name: NAME })
		expect(review.body.originChanges).toEqual([
			{ kind: 'publisher-changed', previous: 'alice', current: 'mallory' },
		])
		const refused = await install(host)
		expect(refused).toMatchObject({
			status: 409,
			body: { error: { code: 'ORIGIN_CHANGE_UNCONFIRMED' } },
		})
		expect(await install(host, { acknowledgeOriginChange: true })).toMatchObject({ status: 200 })
	})

	it('reports recalls, stops a malicious plugin, and lets an admin with sudo turn that off', async () => {
		const SAFETY = '/api/forum/admin/plugin-safety'
		const market = await startFakeMarket()
		try {
			await market.publish({ sequence: 1 })
			const host = boot({}, market.source)
			publish('1.0.0')
			host.sudo()
			await install(host)
			expect((await host.call('GET', SAFETY)).body).toMatchObject({
				list: { sequence: null, checkedAt: null, autoDisable: true },
				alerts: [],
			})

			await market.publish({ sequence: 2, advisories: [advisory({ package: NAME })] })
			const checked = await host.call('POST', `${SAFETY}/check`)
			const alert = {
				pluginId: 'greeter',
				packageName: NAME,
				version: '1.0.0',
				title: { en: 'Greeter' },
				quarantined: true,
				advisory: { id: 'PXA-1', level: 'malicious' },
			}
			expect(checked).toMatchObject({
				status: 200,
				body: { list: { sequence: 2, error: null }, alerts: [alert] },
			})
			expect(await greeterOf(host)).toMatchObject({
				status: 'quarantined',
				loaded: false,
				installed: { quarantined: true, advisories: [{ id: 'PXA-1' }] },
			})
			expect((await host.call('GET', '/api/forum/admin/overview')).body.health).toBe('degraded')
			expect(await host.call('POST', REVIEWS, { name: NAME })).toMatchObject({
				status: 409,
				body: { error: { code: 'ADVISORY_BLOCKED', details: { advisory: { id: 'PXA-1' } } } },
			})

			// Advance past the sudo TTL so the grant expires.
			host.runtime.getSudo().grant(SESSION, 'password', Date.now() - 15 * 60 * 1000)
			expect(await host.call('PUT', SAFETY, { autoDisable: false })).toMatchObject({
				status: 403,
				body: { error: { code: 'SUDO_REQUIRED' } },
			})
			expect((await host.call('PUT', SAFETY, {})).status).toBe(400)
			host.sudo()
			expect((await host.call('PUT', SAFETY, { autoDisable: false })).body).toMatchObject({
				list: { autoDisable: false },
				alerts: [{ ...alert, quarantined: false }],
			})
			expect(await greeterOf(host)).toMatchObject({ status: 'running', loaded: true })
			expect((await host.call('GET', SAFETY, undefined, '')).status).toBe(403)
		} finally {
			await market.close()
		}
	})

	it('answers without a list on a host that has none', async () => {
		const { body } = await boot().call('GET', '/api/forum/admin/plugin-safety')
		expect(body).toEqual({ list: null, alerts: [] })
	})
	it('searches the static catalogue of the registry it is given', async () => {
		const { clearMarketCatalogCache } = await import('../src/installer/market-catalog.ts')
		clearMarketCatalogCache()
		const asked: string[] = []
		let indexBody = JSON.stringify({
			format: 1,
			generatedAt: '2026-12-25T00:00:00.000Z',
			items: [
				{
					id: 'greeter',
					package: NAME,
					title: { en: 'A Greeter B' },
					description: 'Greets members',
					version: '1.1.0',
					engine: '^1.0.0',
					reviewed: true,
					extra: 1,
				},
				{
					id: 'later',
					package: 'pluxum-plugin-later',
					title: { en: 'Later' },
					description: 'A B future plugin',
					version: '1.0.0',
					engine: '^9.0.0',
				},
			],
		})
		let pluginBody = JSON.stringify({
			id: 'greeter',
			package: NAME,
			version: '1.0.0',
			engine: '^1.0.0',
			repositoryUrl: 'javascript:alert(1)',
			url: 'https://registry.pluxum.dev/plugins/greeter',
			capabilities: { network: ['a.example'], hooks: 7 },
			advisories: ['<1.0.0', '<=1.0.0'].map((versions) => ({
				...advisory({ package: NAME }),
				versions,
			})),
			readme: { html: '<p>Hello</p>', truncated: false },
		})
		const server = createServer((request, response) => {
			asked.push(request.url ?? '')
			if (request.url === '/index.json') {
				response.setHeader('etag', '"v1"')
				response.end(indexBody)
				return
			}
			if (request.url === '/plugins/greeter.json') {
				response.end(pluginBody)
				return
			}
			response.statusCode = 404
			response.end()
		})
		await new Promise<void>((done) => {
			server.listen(0, '127.0.0.1', done)
		})
		try {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server has a port
			const { port } = server.address() as AddressInfo
			const MARKET = '/api/forum/admin/plugin-market'
			const host = boot({}, undefined, `http://127.0.0.1:${port}`)
			await host.runtime.startAll()
			host.sudo()
			publish('1.0.0')
			expect((await install(host)).status).toBe(200)
			expect(await host.call('GET', `${MARKET}?q=a%20b&page=1`)).toMatchObject({
				status: 200,
				body: {
					total: 2,
					pageSize: 20,
					items: [
						{
							id: 'greeter',
							compatible: true,
							installedVersion: '1.0.0',
							upgrade: true,
							reviewed: true,
						},
						{ id: 'later', compatible: false, installedVersion: null, reviewed: false },
					],
				},
			})
			// Local filter + in-memory cache: no second fetch to /index.json!
			expect(await host.call('GET', `${MARKET}?q=greeter&page=1`)).toMatchObject({
				status: 200,
				body: { total: 1, items: [{ id: 'greeter' }] },
			})
			expect(asked).toEqual(['/index.json'])
			expect((await host.call('GET', MARKET, undefined, '')).status).toBe(403)
			expect(await host.call('GET', `${MARKET}/greeter`)).toMatchObject({
				status: 200,
				body: {
					compatible: true,
					installedVersion: '1.0.0',
					upgrade: false,
					repositoryUrl: null,
					url: 'https://registry.pluxum.dev/plugins/greeter',
					capabilities: { network: ['a.example'] },
					advisories: [
						{ versions: '<1.0.0', affectsCurrent: false },
						{ versions: '<=1.0.0', affectsCurrent: true },
					],
					readme: { html: '<p>Hello</p>', truncated: false },
				},
			})
			expect(asked).toContain('/plugins/greeter.json')
			expect((await host.call('GET', `${MARKET}/gone`)).status).toBe(404)
			expect((await host.call('GET', `${MARKET}/greeter`, undefined, '')).status).toBe(403)
			clearMarketCatalogCache()
			indexBody = '<html>'
			expect(await host.call('GET', MARKET)).toMatchObject({
				status: 502,
				body: { error: { code: 'MARKET_UNAVAILABLE' } },
			})
			pluginBody = '<html>'
			expect(await host.call('GET', `${MARKET}/greeter`)).toMatchObject({
				status: 502,
				body: { error: { code: 'MARKET_UNAVAILABLE' } },
			})
			expect((await boot().call('GET', MARKET)).status).toBe(404)
			expect((await boot().call('GET', `${MARKET}/greeter`)).status).toBe(404)
		} finally {
			clearMarketCatalogCache()
			server.close()
		}
	})
})

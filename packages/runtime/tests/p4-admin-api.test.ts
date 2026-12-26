import { definePlugin } from '@pluxum/sdk'
import pino from 'pino'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { RuntimeDatabase, SqlResult } from '../src/db/driver.ts'
import { MAX_AUDIT_LOG_LIMIT } from '../src/audit/store.ts'
import {
	createPluxumHttpApp,
	type CreatePluxumHttpAppOptions,
	type SudoVerificationResult,
} from '../src/http/index.ts'
import { MemoryPluginRegistryStore } from '../src/installer/registry-store.ts'
import { PluxumRuntime, RESTART_SUGGESTED_RELOAD_THRESHOLD } from '../src/lifecycle/container.ts'
import {
	createKeyring,
	encryptSecret,
	generateSecretKeyPair,
	type SecretKeyring,
} from '../src/secrets/jwe.ts'
import { MemorySecretStore, PgSecretStore } from '../src/secrets/store.ts'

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
		connectionString: 'postgres://supersecret:password123@db.internal:5432/pluxum',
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readJsonRecord(res: Response): Promise<Record<string, unknown>> {
	const body: unknown = await res.json()
	if (!isRecord(body)) throw new Error(`Expected a JSON object, got ${JSON.stringify(body)}`)
	return body
}

function recordsOf(value: unknown): Record<string, unknown>[] {
	if (!Array.isArray(value)) throw new Error(`Expected an array, got ${JSON.stringify(value)}`)
	return value.filter(isRecord)
}

function recordOf(value: unknown): Record<string, unknown> {
	if (!isRecord(value)) throw new Error(`Expected an object, got ${JSON.stringify(value)}`)
	return value
}

function createTestLogger(): { readonly logger: pino.Logger; readonly lines: string[] } {
	const lines: string[] = []
	const logger = pino(
		{ level: 'warn' },
		{
			write(chunk: string) {
				lines.push(chunk)
			},
		},
	)
	return { logger, lines }
}

describe('SecretStore.listKeys (P4 Track D)', () => {
	it('returns sorted key names only from MemorySecretStore without leaking values', async () => {
		const store = new MemorySecretStore()
		await store.set('alpha', 'z.token', 'secret-z-value')
		await store.set('alpha', 'a.key', 'secret-a-value')
		await store.set('alpha', 'm.pass', 'secret-m-value')
		await store.set('beta', 'other', 'secret-other-value')

		const alphaKeys = await store.listKeys('alpha')
		expect(alphaKeys).toEqual(['a.key', 'm.pass', 'z.token'])
		expect(JSON.stringify(alphaKeys)).not.toContain('secret-')

		expect(await store.listKeys('missing')).toEqual([])
		await store.delete('alpha', 'm.pass')
		expect(await store.listKeys('alpha')).toEqual(['a.key', 'z.token'])
	})

	it('queries only secret_key column in PgSecretStore.listKeys and returns sorted names', async () => {
		const pair = await generateSecretKeyPair('k1')
		const keyring = createKeyring([pair], 'k1')
		const { db, queries } = createMockRuntimeDatabase((query) => {
			if (query.text.includes('FROM "pluxum"."secrets"')) {
				return {
					rows: [
						{ secret_key: 'zeta.key' },
						{ secret_key: 'alpha.key' },
						{ secret_key: 'mid.key' },
					],
				}
			}
			return { rows: [] }
		})

		const store = new PgSecretStore(db, keyring)
		const keys = await store.listKeys('demo')
		expect(keys).toEqual(['alpha.key', 'mid.key', 'zeta.key'])

		const selectQuery = queries.find((q) => q.text.includes('FROM "pluxum"."secrets"'))
		expect(selectQuery?.text).toContain('SELECT "secret_key"')
		expect(selectQuery?.text).not.toContain('"jwe"')
		expect(selectQuery?.text).not.toContain('"kid"')
		expect(selectQuery?.params).toEqual(['demo'])
	})
})

describe('PluxumRuntime P4 lifecycle, safe mode & observability', () => {
	it('skips external plugins in safe mode while running built-in plugins', async () => {
		const started: string[] = []
		const { logger, lines } = createTestLogger()

		class BuiltinPlugin extends definePlugin({ id: 'builtin-core' }) {
			setup() {
				started.push('builtin-core')
			}
		}

		class ExternalPlugin extends definePlugin({ id: 'ext-widget' }) {
			setup() {
				started.push('ext-widget')
			}
		}

		const runtime = new PluxumRuntime({ safeMode: true, logger })
		runtime.registerBuiltIn(BuiltinPlugin)
		runtime.registerBuiltIn(ExternalPlugin, { source: 'external' })

		await runtime.startAll()
		expect(runtime.isSafeMode()).toBe(true)
		expect(started).toEqual(['builtin-core'])
		expect(runtime.getState('builtin-core')?.status).toBe('running')
		expect(runtime.getState('builtin-core')?.source).toBe('builtin')
		expect(runtime.getState('ext-widget')?.status).toBe('stopped')
		expect(runtime.getState('ext-widget')?.source).toBe('external')
		expect(runtime.getEventLoop().enabled).toBe(true)
		expect(lines.some((line) => line.includes('safe mode'))).toBe(true)

		// Calling start() directly on an external plugin in safe mode also skips setup().
		await runtime.start('ext-widget')
		expect(started).toEqual(['builtin-core'])
		expect(runtime.getState('ext-widget')?.status).toBe('stopped')

		await runtime.close()
		expect(runtime.getEventLoop().enabled).toBe(false)
	})

	it('tracks reload count, suggests restart at threshold, and reports safe infrastructure status', async () => {
		class ReloadablePlugin extends definePlugin({ id: 'reloadable' }) {
			setup() {}
		}

		const { db } = createMockRuntimeDatabase(() => ({ rows: [] }))
		const runtime = new PluxumRuntime({ db, version: '2.4.0' })
		runtime.registerBuiltIn(ReloadablePlugin)
		await runtime.startAll()

		expect(runtime.getVersion()).toBe('2.4.0')
		expect(runtime.getReloadCount()).toBe(0)
		expect(runtime.isRestartSuggested()).toBe(false)

		for (let i = 0; i < RESTART_SUGGESTED_RELOAD_THRESHOLD; i += 1) {
			// oxlint-disable-next-line no-await-in-loop -- sequential reloads test counter threshold
			await runtime.reload('reloadable')
		}
		expect(runtime.getReloadCount()).toBe(RESTART_SUGGESTED_RELOAD_THRESHOLD)
		expect(runtime.isRestartSuggested()).toBe(true)

		const status = runtime.getInfrastructureStatus()
		expect(Object.keys(status).toSorted()).toEqual([
			'cache',
			'db',
			'jobs',
			'redis',
			'storage',
			'workers',
		])
		expect(status.db).toEqual({ available: true, status: 'ready', detail: 'pg' })
		expect(status.redis).toEqual({ available: false, status: 'unconfigured' })
		expect(status.cache.available).toBe(true)
		expect(status.jobs).toEqual({ available: true, status: 'ready', detail: 'pg-boss' })

		const serialized = JSON.stringify(status)
		expect(serialized).not.toContain('supersecret')
		expect(serialized).not.toContain('password123')
		expect(serialized).not.toContain('postgres://')
		expect(serialized).not.toContain('db.internal')

		await runtime.close()
	})
})

describe('Pluxum admin HTTP APIs (P4 Track D)', () => {
	const DemoConfigSchema = z.object({
		endpoint: z.string().default('https://api.example.com'),
		retries: z.number().int().min(0).max(10).default(3),
	})

	async function setupTestApp(options?: {
		safeMode?: boolean
		requireSudoForSecrets?: boolean
		opsHandlers?: Readonly<Record<string, (ctx: { actorId: string | null }) => unknown>>
	}) {
		const runtime = new PluxumRuntime({
			version: '2.9.0',
			safeMode: options?.safeMode ?? false,
		})

		class DemoPlugin extends definePlugin({ id: 'demo', config: DemoConfigSchema }) {
			setup() {}
		}
		class ExternalPlugin extends definePlugin({ id: 'ext-addon' }) {
			setup() {}
		}

		runtime.registerBuiltIn(DemoPlugin)
		runtime.registerBuiltIn(ExternalPlugin, { source: 'external' })
		await runtime.startAll()

		runtime.getMetrics().record('demo', 'hook', 'onPost', 42)

		const { app } = createPluxumHttpApp({
			runtime,
			allowsOrigin: () => true,
			authorizeAdminActor: (request) => request.headers.get('x-admin-actor'),
			getAdminSessionId: (request) => request.headers.get('x-admin-session'),
			requireSudoForSecrets: options?.requireSudoForSecrets,
			opsHandlers: options?.opsHandlers,
			configureRoutes(hostApp) {
				hostApp.get('/api/forum/admin/site', (c) => c.json({ scope: 'forum-plugin' }))
				hostApp.get('/api/forum/admin/users', (c) => c.json({ scope: 'forum-users' }))
			},
		})

		return { runtime, app }
	}

	it('enforces 403 auth gating on runtime admin routes without intercepting forum plugin admin routes', async () => {
		const { runtime, app } = await setupTestApp()
		try {
			const protectedRequests = [
				new Request('http://localhost/api/forum/admin/overview'),
				new Request('http://localhost/api/forum/admin/plugins'),
				new Request('http://localhost/api/forum/admin/audit'),
				new Request('http://localhost/api/forum/admin/ops'),
				new Request('http://localhost/api/forum/admin/sudo'),
				new Request('http://localhost/api/forum/admin/plugins/demo/config', {
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ value: { retries: 2 } }),
				}),
				new Request('http://localhost/api/forum/admin/plugins/demo/secrets/apiKey', {
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ value: 'top-secret' }),
				}),
				new Request('http://localhost/api/forum/admin/plugins/demo/enable', { method: 'POST' }),
				new Request('http://localhost/api/forum/admin/plugins/demo/disable', { method: 'POST' }),
				new Request('http://localhost/api/forum/admin/ops/gc', { method: 'POST' }),
			]

			for (const req of protectedRequests) {
				// oxlint-disable-next-line no-await-in-loop -- sequential verification across routes
				const res = await app.request(req)
				expect(res.status, `${req.method} ${req.url}`).toBe(403)
			}

			// Other /api/forum/admin/* routes stay owned by the forum plugin.
			const siteRes = await app.request('/api/forum/admin/site')
			expect(siteRes.status).toBe(200)
			expect(await siteRes.json()).toEqual({ scope: 'forum-plugin' })

			const usersRes = await app.request('/api/forum/admin/users')
			expect(usersRes.status).toBe(200)
			expect(await usersRes.json()).toEqual({ scope: 'forum-users' })
		} finally {
			await runtime.close()
		}
	})

	it('serves /overview and enriched backward-compatible /plugins', async () => {
		const { runtime, app } = await setupTestApp({ safeMode: true })
		try {
			await runtime.setSecret('demo', 'webhook.secret', 'ultra-secret-value', 'seed-admin')
			const headers = { 'x-admin-actor': 'admin-1' }

			const overviewRes = await app.request('/api/forum/admin/overview', { headers })
			expect(overviewRes.status).toBe(200)
			const overview = await readJsonRecord(overviewRes)
			expect(overview.health).toBe('ok')
			expect(overview.version).toBe('2.9.0')
			expect(overview.epoch).toBe(runtime.getEpoch())
			expect(typeof overview.uptimeSeconds).toBe('number')
			expect(overview.safeMode).toBe(true)
			expect(overview.restartSuggested).toBe(false)
			expect(overview.eventLoop).toBeDefined()
			expect(Array.isArray(overview.slowPlugins)).toBe(true)
			expect(Array.isArray(overview.recentAudit)).toBe(true)
			expect(overview.components).toBeDefined()
			expect(JSON.stringify(overview)).not.toContain('ultra-secret-value')

			const pluginsRes = await app.request('/api/forum/admin/plugins', { headers })
			expect(pluginsRes.status).toBe(200)
			const pluginsBody = await readJsonRecord(pluginsRes)
			const pluginList = recordsOf(pluginsBody.plugins)
			expect(pluginsBody.epoch).toBe(runtime.getEpoch())
			expect(pluginsBody.safeMode).toBe(true)
			expect(pluginsBody.restartSuggested).toBe(false)

			const demo = pluginList.find((p) => p.id === 'demo')
			expect(demo?.status).toBe('running')
			expect(demo?.source).toBe('builtin')
			expect(demo?.enabled).toBe(true)
			expect(demo?.safeMode).toBe(false)
			expect(demo?.configRevision).toBe(0)
			expect(demo?.configValue).toEqual({ endpoint: 'https://api.example.com', retries: 3 })
			expect(demo?.configSchema).toBeDefined()
			expect(demo?.secretKeys).toEqual(['webhook.secret'])

			const ext = pluginList.find((p) => p.id === 'ext-addon')
			expect(ext?.status).toBe('stopped')
			expect(ext?.source).toBe('external')
			expect(ext?.safeMode).toBe(true)
			expect(JSON.stringify(pluginsBody)).not.toContain('ultra-secret-value')
		} finally {
			await runtime.close()
		}
	})

	it('handles PUT /plugins/:id/config (200, 404, 409, 422, and the sudo gate)', async () => {
		const { runtime, app } = await setupTestApp()
		try {
			const headers = {
				'x-admin-actor': 'admin-config',
				'x-admin-session': 'sess-1',
				'content-type': 'application/json',
			}

			// 403 SUDO_REQUIRED for a secret without active sudo; which else do is in graded-sudo.
			const plainRes = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers,
				body: JSON.stringify({ value: { retries: 1 }, secrets: { apiKey: 'sk-denied' } }),
			})
			expect(plainRes.status).toBe(403)
			expect(await plainRes.json()).toMatchObject({ error: { code: 'SUDO_REQUIRED' } })
			expect((await runtime.getConfigSnapshot('demo')).revision).toBe(0)
			runtime.getSudo().grant('sess-1', 'password')

			// 404 for unknown plugin.
			const missingRes = await app.request('/api/forum/admin/plugins/nonexistent/config', {
				method: 'PUT',
				headers,
				body: JSON.stringify({ value: {} }),
			})
			expect(missingRes.status).toBe(404)

			// 422 for invalid config.
			const invalidRes = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers,
				body: JSON.stringify({ value: { retries: 99 } }),
			})
			expect(invalidRes.status).toBe(422)

			// Empty secret strings are left unchanged.
			const okConfigRes = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers,
				body: JSON.stringify({
					value: { endpoint: 'https://new.example.com', retries: 5 },
					expectedRevision: 0,
					secrets: { apiKey: '' },
				}),
			})
			expect(okConfigRes.status).toBe(200)
			expect(await okConfigRes.json()).toEqual({ ok: true, revision: 1, secretKeys: [] })

			// 409 revision conflict when expectedRevision is stale.
			const conflictRes = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers,
				body: JSON.stringify({
					value: { endpoint: 'https://stale.example.com', retries: 2 },
					expectedRevision: 0,
				}),
			})
			expect(conflictRes.status).toBe(409)

			// Save config + secret together.
			const okWithSecret = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers,
				body: JSON.stringify({
					value: { endpoint: 'https://final.example.com', retries: 4 },
					expectedRevision: 1,
					secrets: { apiKey: 'sk-live-super-secret' },
				}),
			})
			expect(okWithSecret.status).toBe(200)
			expect(await okWithSecret.json()).toEqual({
				ok: true,
				revision: 2,
				secretKeys: ['apiKey'],
			})

			// Secret value must NEVER appear in audit log entries.
			const audit = await runtime.getAuditStore().list({ limit: 50 })
			expect(JSON.stringify(audit.entries)).not.toContain('sk-live-super-secret')
		} finally {
			await runtime.close()
		}
	})

	it('writes and deletes secrets with sudo checks and never logs secret values', async () => {
		const { runtime, app } = await setupTestApp()
		try {
			const baseHeaders = {
				'x-admin-actor': 'admin-sec',
				'x-admin-session': 'sess-sec',
				'content-type': 'application/json',
			}

			// Blocked without sudo.
			const deniedPut = await app.request('/api/forum/admin/plugins/demo/secrets/oauth.secret', {
				method: 'PUT',
				headers: baseHeaders,
				body: JSON.stringify({ value: 'my-oauth-secret-999' }),
			})
			expect(deniedPut.status).toBe(403)
			expect(await deniedPut.json()).toMatchObject({ error: { code: 'SUDO_REQUIRED' } })

			const deniedDel = await app.request('/api/forum/admin/plugins/demo/secrets/oauth.secret', {
				method: 'DELETE',
				headers: baseHeaders,
			})
			expect(deniedDel.status).toBe(403)

			// Grant sudo.
			runtime.getSudo().grant('sess-sec', 'passkey')
			const putRes = await app.request('/api/forum/admin/plugins/demo/secrets/oauth.secret', {
				method: 'PUT',
				headers: baseHeaders,
				body: JSON.stringify({ value: 'my-oauth-secret-999' }),
			})
			expect(putRes.status).toBe(200)
			expect(await putRes.json()).toEqual({
				ok: true,
				key: 'oauth.secret',
				secretKeys: ['oauth.secret'],
			})

			const delRes = await app.request('/api/forum/admin/plugins/demo/secrets/oauth.secret', {
				method: 'DELETE',
				headers: baseHeaders,
			})
			expect(delRes.status).toBe(200)
			expect(await delRes.json()).toEqual({ ok: true, key: 'oauth.secret', secretKeys: [] })

			const audit = await runtime.getAuditStore().list({ action: 'secret.*' })
			expect(audit.total).toBe(2)
			expect(audit.entries.map((e) => e.action).toSorted()).toEqual(['secret.delete', 'secret.set'])
			expect(JSON.stringify(audit.entries)).not.toContain('my-oauth-secret-999')
		} finally {
			await runtime.close()
		}
	})

	it('enables and disables plugins with epoch bump and audit trail', async () => {
		const { runtime, app } = await setupTestApp()
		try {
			const headers = { 'x-admin-actor': 'admin-life' }
			const epochBefore = runtime.getEpoch()

			const disableRes = await app.request('/api/forum/admin/plugins/demo/disable', {
				method: 'POST',
				headers,
			})
			expect(disableRes.status).toBe(200)
			const disabledBody = await readJsonRecord(disableRes)
			expect(disabledBody.ok).toBe(true)
			expect(disabledBody.epoch).toBeGreaterThan(epochBefore)
			expect(recordOf(disabledBody.plugin).enabled).toBe(false)
			expect(recordOf(disabledBody.plugin).status).toBe('stopped')

			const enableRes = await app.request('/api/forum/admin/plugins/demo/enable', {
				method: 'POST',
				headers,
			})
			expect(enableRes.status).toBe(200)
			const enabledBody = await readJsonRecord(enableRes)
			expect(enabledBody.ok).toBe(true)
			expect(enabledBody.epoch).toBeGreaterThan(Number(disabledBody.epoch))
			expect(recordOf(enabledBody.plugin).enabled).toBe(true)
			expect(recordOf(enabledBody.plugin).status).toBe('running')

			const audit = await runtime.getAuditStore().list({ action: 'plugin.*' })
			expect(audit.total).toBe(2)
			expect(audit.entries.map((e) => e.action).toSorted()).toEqual([
				'plugin.disable',
				'plugin.enable',
			])
		} finally {
			await runtime.close()
		}
	})

	it('filters, paginates, and exports CSV from GET /audit', async () => {
		const { runtime, app } = await setupTestApp()
		try {
			const store = runtime.getAuditStore()
			await store.record({
				actorId: 'alice',
				action: 'plugin.enable',
				targetType: 'plugin',
				targetId: 'alpha',
				createdAt: new Date('2026-12-01T10:00:00.000Z'),
			})
			await store.record({
				actorId: 'alice',
				action: 'plugin.disable',
				targetType: 'plugin',
				targetId: 'alpha',
				createdAt: new Date('2026-12-02T10:00:00.000Z'),
			})
			await store.record({
				actorId: 'bob',
				action: 'config.update',
				targetType: 'config',
				targetId: 'beta',
				createdAt: new Date('2026-12-03T10:00:00.000Z'),
			})

			const headers = { 'x-admin-actor': 'alice' }

			// Filter + paginate JSON.
			const filtered = await app.request(
				'/api/forum/admin/audit?actorId=alice&action=plugin.*&targetType=plugin&targetId=alpha&since=2026-12-01T00:00:00.000Z&until=2026-12-02T23:59:59.000Z&page=1&pageSize=1',
				{ headers },
			)
			expect(filtered.status).toBe(200)
			const page1 = await readJsonRecord(filtered)
			expect(page1.total).toBe(2)
			expect(page1.page).toBe(1)
			expect(page1.pageSize).toBe(1)
			expect(recordsOf(page1.items).map((item) => item.action)).toEqual(['plugin.disable'])

			// Invalid timestamp -> 400.
			const badDate = await app.request('/api/forum/admin/audit?since=not-a-date', { headers })
			expect(badDate.status).toBe(400)

			// CSV download.
			const csvRes = await app.request('/api/forum/admin/audit?format=csv', { headers })
			expect(csvRes.status).toBe(200)
			expect(csvRes.headers.get('content-type')).toBe('text/csv; charset=utf-8')
			expect(csvRes.headers.get('content-disposition')).toBe(
				'attachment; filename="pluxum-audit.csv"',
			)
			const csvText = await csvRes.text()
			expect(csvText.startsWith('id,actor_id,action,target_type,target_id,detail,created_at')).toBe(
				true,
			)
			expect(csvText).toContain('plugin.enable')
			expect(csvText).toContain('config.update')
		} finally {
			await runtime.close()
		}
	})

	it('serves GET /ops, invokes POST /ops/:action with audit, and reports GET /sudo', async () => {
		const calls: Array<string | null> = []
		const { runtime, app } = await setupTestApp({
			opsHandlers: {
				flushCache: ({ actorId }) => {
					calls.push(actorId)
					return { cleared: true }
				},
				failAction: () => {
					throw new Error('simulated ops failure')
				},
			},
		})
		try {
			const headers = {
				'x-admin-actor': 'ops-admin',
				'x-admin-session': 'ops-session',
			}

			const opsRes = await app.request('/api/forum/admin/ops', { headers })
			expect(opsRes.status).toBe(200)
			const opsBody = await readJsonRecord(opsRes)
			expect(opsBody.status).toBe('ok')
			expect(opsBody.version).toBe('2.9.0')
			expect(opsBody.availableActions).toEqual(['flushCache', 'failAction'])
			expect(opsBody.components).toBeDefined()

			// Invoke registered action.
			const runRes = await app.request('/api/forum/admin/ops/flushCache', {
				method: 'POST',
				headers,
			})
			expect(runRes.status).toBe(200)
			expect(await runRes.json()).toEqual({
				ok: true,
				action: 'flushCache',
				result: { cleared: true },
			})
			expect(calls).toEqual(['ops-admin'])

			// Unknown and prototype keys return 404.
			expect(
				(await app.request('/api/forum/admin/ops/unknown', { method: 'POST', headers })).status,
			).toBe(404)
			expect(
				(await app.request('/api/forum/admin/ops/toString', { method: 'POST', headers })).status,
			).toBe(404)

			// Failing ops action returns 500 and is audit-logged.
			const failRes = await app.request('/api/forum/admin/ops/failAction', {
				method: 'POST',
				headers,
			})
			expect(failRes.status).toBe(500)

			const opsAudit = await runtime.getAuditStore().list({ action: 'ops.*' })
			expect(opsAudit.total).toBe(2)

			// GET /sudo inactive -> active.
			const sudoInactive = await app.request('/api/forum/admin/sudo', { headers })
			expect(sudoInactive.status).toBe(200)
			expect(await sudoInactive.json()).toEqual({ active: false, remainingMs: 0 })

			runtime.getSudo().grant('ops-session', 'oidc')
			const sudoActive = await app.request('/api/forum/admin/sudo', { headers })
			expect(sudoActive.status).toBe(200)
			const activeBody = await readJsonRecord(sudoActive)
			expect(activeBody.active).toBe(true)
			expect(activeBody.method).toBe('oidc')
			expect(activeBody.remainingMs).toBeGreaterThan(0)
		} finally {
			await runtime.close()
		}
	})
})

describe('Pluxum admin HTTP APIs (P4 hardening)', () => {
	const ConfigSchema = z.object({
		endpoint: z.string().default('https://api.example.com'),
		retries: z.number().int().min(0).max(10).default(3),
	})

	interface HardenedAppOptions {
		readonly keyring?: SecretKeyring
		readonly secretStore?: MemorySecretStore
		readonly registryStore?: MemoryPluginRegistryStore
		readonly verifySudo?: (request: Request, body: unknown) => Promise<SudoVerificationResult>
		readonly getAdminSudoMethods?: CreatePluxumHttpAppOptions['getAdminSudoMethods']
		readonly beginOidcSudo?: CreatePluxumHttpAppOptions['beginOidcSudo']
		readonly opsHandlers?: Readonly<Record<string, () => unknown>>
		readonly extraPlugins?: readonly Parameters<PluxumRuntime['registerBuiltIn']>[0][]
	}

	async function setupHardenedApp(options: HardenedAppOptions = {}) {
		const runtime = new PluxumRuntime({
			version: '3.0.0',
			safeMode: false,
			keyring: options.keyring,
			secretStore: options.secretStore,
			registryStore: options.registryStore,
		})
		class DemoPlugin extends definePlugin({ id: 'demo', config: ConfigSchema }) {
			setup() {
				// A config the plugin cannot start with, to exercise rollback.
				if (this.ctx.config.retries === 7) throw new Error('retries=7 is unsupported')
			}
		}
		runtime.registerBuiltIn(DemoPlugin)
		for (const extra of options.extraPlugins ?? []) runtime.registerBuiltIn(extra)
		await runtime.startAll()

		const { app } = createPluxumHttpApp({
			runtime,
			allowsOrigin: () => true,
			authorizeAdminActor: (request) => request.headers.get('x-admin-actor'),
			isAdminRequestAuthenticated: (request) => request.headers.has('x-signed-in'),
			getAdminSessionId: (request) => request.headers.get('x-admin-session'),
			verifySudo: options.verifySudo,
			getAdminSudoMethods: options.getAdminSudoMethods,
			beginOidcSudo: options.beginOidcSudo,
			opsHandlers: options.opsHandlers,
		})
		return { runtime, app }
	}

	const jsonHeaders = {
		'x-admin-actor': 'admin-h',
		'x-admin-session': 'sess-h',
		'content-type': 'application/json',
	}

	it('answers 401 for anonymous callers and 403 for signed-in non-admins', async () => {
		const { runtime, app } = await setupHardenedApp()
		try {
			const anon = await app.request('/api/forum/admin/overview')
			expect(anon.status).toBe(401)
			expect(await readJsonRecord(anon)).toMatchObject({ error: { code: 'unauthorized' } })

			const nonAdmin = await app.request('/api/forum/admin/overview', {
				headers: { 'x-signed-in': '1' },
			})
			expect(nonAdmin.status).toBe(403)
			expect(await readJsonRecord(nonAdmin)).toMatchObject({ error: { code: 'forbidden' } })

			const publicKey = await app.request('/api/forum/admin/secrets/public-key')
			expect(publicKey.status).toBe(401)
		} finally {
			await runtime.close()
		}
	})

	it('fails closed on secret writes when no session ID provider is configured', async () => {
		const runtime = new PluxumRuntime({ safeMode: false })
		class DemoPlugin extends definePlugin({ id: 'demo' }) {
			setup() {}
		}
		runtime.registerBuiltIn(DemoPlugin)
		await runtime.startAll()
		const { app } = createPluxumHttpApp({
			runtime,
			allowsOrigin: () => true,
			authorizeAdminActor: () => 'admin',
		})
		try {
			const res = await app.request('/api/forum/admin/plugins/demo/secrets/apiKey', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ value: 'should-not-save' }),
			})
			expect(res.status).toBe(403)
			expect(await readJsonRecord(res)).toMatchObject({ error: { code: 'SUDO_REQUIRED' } })
			expect(await runtime.listSecretKeys('demo')).toEqual([])
		} finally {
			await runtime.close()
		}
	})

	it('grants sudo via POST /sudo only through verifySudo', async () => {
		const unconfigured = await setupHardenedApp()
		try {
			const res = await unconfigured.app.request('/api/forum/admin/sudo', {
				method: 'POST',
				headers: jsonHeaders,
				body: JSON.stringify({ password: 'x' }),
			})
			expect(res.status).toBe(501)
			expect(await readJsonRecord(res)).toMatchObject({ error: { code: 'not_implemented' } })
		} finally {
			await unconfigured.runtime.close()
		}

		const { runtime, app } = await setupHardenedApp({
			verifySudo: async (_request, body) =>
				isRecord(body) && body.password === 'correct horse'
					? { ok: true, method: 'password' }
					: { ok: false, message: 'Wrong password' },
		})
		try {
			const denied = await app.request('/api/forum/admin/sudo', {
				method: 'POST',
				headers: jsonHeaders,
				body: JSON.stringify({ password: 'nope' }),
			})
			expect(denied.status).toBe(403)
			expect(await readJsonRecord(denied)).toMatchObject({ error: { code: 'sudo_denied' } })
			expect(runtime.getSudo().status('sess-h').active).toBe(false)

			const noSession = await app.request('/api/forum/admin/sudo', {
				method: 'POST',
				headers: { 'x-admin-actor': 'admin-h', 'content-type': 'application/json' },
				body: JSON.stringify({ password: 'correct horse' }),
			})
			expect(noSession.status).toBe(401)

			const granted = await app.request('/api/forum/admin/sudo', {
				method: 'POST',
				headers: jsonHeaders,
				body: JSON.stringify({ password: 'correct horse' }),
			})
			expect(granted.status).toBe(200)
			const body = await readJsonRecord(granted)
			expect(body.active).toBe(true)
			expect(body.method).toBe('password')
			expect(typeof body.expiresAt).toBe('number')
			expect(Number(body.remainingMs)).toBeGreaterThan(0)
			expect(runtime.getSudo().status('sess-h').active).toBe(true)

			const secretRes = await app.request('/api/forum/admin/plugins/demo/secrets/apiKey', {
				method: 'PUT',
				headers: jsonHeaders,
				body: JSON.stringify({ value: 'after-sudo' }),
			})
			expect(secretRes.status).toBe(200)

			const audit = await runtime.getAuditStore().list({ action: 'sudo.*' })
			expect(audit.entries.map((e) => e.action).toSorted()).toEqual(['sudo.denied', 'sudo.grant'])
			expect(JSON.stringify(audit.entries)).not.toContain('correct horse')
		} finally {
			await runtime.close()
		}
	})

	it('reports sudo methods on GET /sudo and initiates OIDC re-auth via POST /sudo/oidc', async () => {
		const unconfigured = await setupHardenedApp()
		try {
			const res = await unconfigured.app.request('/api/forum/admin/sudo/oidc', {
				method: 'POST',
				headers: jsonHeaders,
				body: JSON.stringify({ returnTo: '/admin/plugins' }),
			})
			expect(res.status).toBe(501)
		} finally {
			await unconfigured.runtime.close()
		}

		const { runtime, app } = await setupHardenedApp({
			getAdminSudoMethods: async () => ({ methods: ['oidc'], oidcLabel: 'Zitadel' }),
			beginOidcSudo: async (_request, returnTo) => ({
				ok: true,
				url: `https://idp.test/authorize?prompt=login&max_age=0&returnTo=${encodeURIComponent(returnTo ?? '')}`,
			}),
		})
		try {
			const statusRes = await app.request('/api/forum/admin/sudo', { headers: jsonHeaders })
			expect(statusRes.status).toBe(200)
			expect(await readJsonRecord(statusRes)).toEqual({
				active: false,
				remainingMs: 0,
				methods: ['oidc'],
				oidcLabel: 'Zitadel',
			})

			const noSession = await app.request('/api/forum/admin/sudo/oidc', {
				method: 'POST',
				headers: { 'x-admin-actor': 'admin-h', 'content-type': 'application/json' },
				body: JSON.stringify({ returnTo: '/admin/plugins' }),
			})
			expect(noSession.status).toBe(401)

			const startRes = await app.request('/api/forum/admin/sudo/oidc', {
				method: 'POST',
				headers: jsonHeaders,
				body: JSON.stringify({ returnTo: '/admin/plugins' }),
			})
			expect(startRes.status).toBe(200)
			expect(await readJsonRecord(startRes)).toEqual({
				url: 'https://idp.test/authorize?prompt=login&max_age=0&returnTo=%2Fadmin%2Fplugins',
			})
		} finally {
			await runtime.close()
		}
	})

	it('serves GET /secrets/public-key and stores client-encrypted JWE secrets', async () => {
		const missing = await setupHardenedApp()
		try {
			const res = await missing.app.request('/api/forum/admin/secrets/public-key', {
				headers: jsonHeaders,
			})
			expect(res.status).toBe(404)
		} finally {
			await missing.runtime.close()
		}

		const pair = await generateSecretKeyPair('kid-1')
		const keyring = createKeyring([pair], 'kid-1')
		const secretStore = new MemorySecretStore(keyring)
		const { runtime, app } = await setupHardenedApp({ keyring, secretStore })
		try {
			const keyRes = await app.request('/api/forum/admin/secrets/public-key', {
				headers: jsonHeaders,
			})
			expect(keyRes.status).toBe(200)
			const keyBody = await readJsonRecord(keyRes)
			expect(keyBody.kid).toBe('kid-1')
			const publicJwk = recordOf(keyBody.publicJwk)
			expect(publicJwk.kty).toBe(pair.publicJwk.kty)
			expect(publicJwk.d).toBeUndefined()

			runtime.getSudo().grant('sess-h', 'passkey')

			// PUT /secrets/:key with a JWE.
			const jwe = await encryptSecret(
				pair.publicJwk,
				'kid-1',
				{ pluginId: 'demo', secretKey: 'apiKey' },
				'jwe-plaintext-1',
			)
			const putRes = await app.request('/api/forum/admin/plugins/demo/secrets/apiKey', {
				method: 'PUT',
				headers: jsonHeaders,
				body: JSON.stringify({ jwe, kid: 'kid-1' }),
			})
			expect(putRes.status).toBe(200)
			expect(await secretStore.get('demo', 'apiKey')).toBe('jwe-plaintext-1')

			// Unknown kid is the caller's error.
			const badKid = await app.request('/api/forum/admin/plugins/demo/secrets/apiKey', {
				method: 'PUT',
				headers: jsonHeaders,
				body: JSON.stringify({ jwe, kid: 'kid-unknown' }),
			})
			expect(badKid.status).toBe(400)

			// PUT /config with a JWE secret entry.
			const tokenJwe = await encryptSecret(
				pair.publicJwk,
				'kid-1',
				{ pluginId: 'demo', secretKey: 'token' },
				'jwe-plaintext-2',
			)
			const configRes = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers: jsonHeaders,
				body: JSON.stringify({
					value: { endpoint: 'https://jwe.example.com', retries: 2 },
					secrets: { token: { jwe: tokenJwe, kid: 'kid-1' } },
				}),
			})
			expect(configRes.status).toBe(200)
			expect(await readJsonRecord(configRes)).toEqual({
				ok: true,
				revision: 1,
				secretKeys: ['apiKey', 'token'],
			})
			expect(await secretStore.get('demo', 'token')).toBe('jwe-plaintext-2')

			const audit = await runtime.getAuditStore().list({ action: 'secret.*' })
			expect(JSON.stringify(audit.entries)).not.toContain('jwe-plaintext')
			expect(JSON.stringify(audit.entries)).not.toContain(jwe)
		} finally {
			await runtime.close()
		}
	})

	it('keeps stored config untouched on secrets-only PUT /config', async () => {
		const { runtime, app } = await setupHardenedApp()
		try {
			await runtime.updateConfig('demo', { endpoint: 'https://kept.example.com', retries: 4 })
			const before = await runtime.getConfigSnapshot('demo')
			expect(before.revision).toBe(1)

			runtime.getSudo().grant('sess-h', 'password')
			const res = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers: jsonHeaders,
				body: JSON.stringify({ secrets: { apiKey: 'only-a-secret' } }),
			})
			expect(res.status).toBe(200)
			expect(await readJsonRecord(res)).toEqual({ ok: true, revision: 1, secretKeys: ['apiKey'] })
			const after = await runtime.getConfigSnapshot('demo')
			expect(after.value).toEqual({ endpoint: 'https://kept.example.com', retries: 4 })
			expect(after.revision).toBe(1)

			const empty = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers: jsonHeaders,
				body: JSON.stringify({}),
			})
			expect(empty.status).toBe(400)
		} finally {
			await runtime.close()
		}
	})

	it('rolls back a config the plugin cannot restart with and audits the failure', async () => {
		const { runtime, app } = await setupHardenedApp()
		try {
			runtime.getSudo().grant('sess-h', 'password')
			const reloadsBefore = runtime.getReloadCount()
			const res = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers: jsonHeaders,
				body: JSON.stringify({ value: { endpoint: 'https://bad.example.com', retries: 7 } }),
			})
			expect(res.status).toBe(422)
			expect(await readJsonRecord(res)).toMatchObject({ error: { code: 'config_apply_failed' } })

			expect(runtime.getState('demo')?.status).toBe('running')
			const snapshot = await runtime.getConfigSnapshot('demo')
			expect(snapshot.value).toEqual({ endpoint: 'https://api.example.com', retries: 3 })
			// Only the successful restore reload counts.
			expect(runtime.getReloadCount()).toBe(reloadsBefore + 1)

			const audit = await runtime.getAuditStore().list({ action: 'config.*' })
			expect(audit.entries.map((e) => e.action)).toEqual(['config.update_failed'])
		} finally {
			await runtime.close()
		}
	})

	it('refuses to disable protected built-in plugins with 409', async () => {
		class CorePlugin extends definePlugin({ id: 'core' }) {
			setup() {}
		}
		const { runtime, app } = await setupHardenedApp({ extraPlugins: [CorePlugin] })
		try {
			const res = await app.request('/api/forum/admin/plugins/core/disable', {
				method: 'POST',
				headers: jsonHeaders,
			})
			expect(res.status).toBe(409)
			expect(await readJsonRecord(res)).toMatchObject({ error: { code: 'protected_plugin' } })
			expect(runtime.getState('core')?.status).toBe('running')
			expect(runtime.getState('core')?.enabled).toBe(true)
		} finally {
			await runtime.close()
		}
	})

	it('exports every matching audit row as CSV across store batches', async () => {
		const { runtime, app } = await setupHardenedApp()
		try {
			const total = MAX_AUDIT_LOG_LIMIT + 55
			const store = runtime.getAuditStore()
			await Promise.all(
				Array.from({ length: total }, (_, index) =>
					store.record({
						actorId: 'bulk',
						action: 'bulk.event',
						targetType: 'test',
						targetId: `row-${index}`,
					}),
				),
			)
			const csvRes = await app.request('/api/forum/admin/audit?format=csv&action=bulk.*', {
				headers: jsonHeaders,
			})
			expect(csvRes.status).toBe(200)
			const lines = (await csvRes.text()).trim().split('\n')
			expect(lines).toHaveLength(total + 1)

			// An explicit page keeps page semantics.
			const paged = await app.request(
				'/api/forum/admin/audit?format=csv&action=bulk.*&page=1&pageSize=10',
				{ headers: jsonHeaders },
			)
			expect((await paged.text()).trim().split('\n')).toHaveLength(11)
		} finally {
			await runtime.close()
		}
	})

	it('records setup, config.update and ops timings in plugin metrics', async () => {
		const { runtime, app } = await setupHardenedApp({
			opsHandlers: { flushCache: () => ({ cleared: true }) },
		})
		try {
			const opNames = (pluginId: string) =>
				runtime
					.getMetrics()
					.snapshot()
					.find((summary) => summary.pluginId === pluginId)
					?.operations.map((op) => op.name) ?? []

			expect(opNames('demo')).toContain('setup')
			runtime.getSudo().grant('sess-h', 'password')

			const res = await app.request('/api/forum/admin/plugins/demo/config', {
				method: 'PUT',
				headers: jsonHeaders,
				body: JSON.stringify({ value: { endpoint: 'https://metrics.example.com', retries: 1 } }),
			})
			expect(res.status).toBe(200)
			expect(opNames('demo')).toEqual(expect.arrayContaining(['config.update', 'dispose', 'setup']))

			const opsRes = await app.request('/api/forum/admin/ops/flushCache', {
				method: 'POST',
				headers: jsonHeaders,
			})
			expect(opsRes.status).toBe(200)
			expect(opNames('host-ops')).toEqual(['ops.flushCache'])

			const overview = await readJsonRecord(
				await app.request('/api/forum/admin/overview', { headers: jsonHeaders }),
			)
			const slowIds = recordsOf(overview.slowPlugins).map((p) => p.pluginId)
			expect(slowIds).toEqual(expect.arrayContaining(['demo', 'host-ops']))
		} finally {
			await runtime.close()
		}
	})

	it('persists disablePlugin across runtimes sharing a registry store', async () => {
		const registryStore = new MemoryPluginRegistryStore()
		class OtherPlugin extends definePlugin({ id: 'other' }) {
			setup() {}
		}
		const first = await setupHardenedApp({ registryStore, extraPlugins: [OtherPlugin] })
		try {
			const res = await first.app.request('/api/forum/admin/plugins/demo/disable', {
				method: 'POST',
				headers: jsonHeaders,
			})
			expect(res.status).toBe(200)
		} finally {
			await first.runtime.close()
		}
		expect((await registryStore.getPlugin('demo'))?.enabled).toBe(false)

		const second = await setupHardenedApp({ registryStore, extraPlugins: [OtherPlugin] })
		try {
			expect(second.runtime.getState('demo')?.enabled).toBe(false)
			expect(second.runtime.getState('demo')?.status).toBe('stopped')
			expect(second.runtime.getState('other')?.enabled).toBe(true)
			expect(second.runtime.getState('other')?.status).toBe('running')

			await second.runtime.enablePlugin('demo', 'admin-h')
			expect((await registryStore.getPlugin('demo'))?.enabled).toBe(true)
		} finally {
			await second.runtime.close()
		}

		const third = await setupHardenedApp({ registryStore, extraPlugins: [OtherPlugin] })
		try {
			expect(third.runtime.getState('demo')?.status).toBe('running')
		} finally {
			await third.runtime.close()
		}
	})
})

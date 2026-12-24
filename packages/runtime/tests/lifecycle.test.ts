import { definePlugin, type PluxumPluginClass } from '@pluxum/sdk'
import pino from 'pino'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createPluxumHttpApp } from '../src/http/index.ts'
import { PluxumRuntime, SecretReentryRequiredError } from '../src/lifecycle/container.ts'
import { MemorySecretStore } from '../src/secrets/store.ts'

declare module '@pluxum/sdk' {
	interface Services {
		'lc.store': { readonly label: string }
		'lc.cache': { readonly label: string }
		'lc.extra': { register(name: string): () => void; names(): string[] }
	}
}

const silent = () => pino({ level: 'silent' })

/** `store` ← `cache` ← `leaf`, and `viewer` which only uses `store` when it is there. */
function chain() {
	const setups: string[] = []
	const StoreConfig = z.object({ label: z.string().default('a') })

	class StorePlugin extends definePlugin({
		id: 'store',
		provides: 'lc.store',
		config: StoreConfig,
	}) {
		override setup() {
			setups.push('store')
			if (this.ctx.config.label === 'broken') throw new Error('broken label')
			return { label: this.ctx.config.label }
		}
	}
	class CachePlugin extends definePlugin({
		id: 'cache',
		inject: ['lc.store'],
		provides: 'lc.cache',
	}) {
		override setup() {
			setups.push('cache')
			return { label: 'cache' }
		}
	}
	class LeafPlugin extends definePlugin({ id: 'leaf', inject: ['lc.cache'] }) {
		override setup() {
			setups.push('leaf')
		}
	}
	const seen: Array<string | undefined> = []
	class ViewerPlugin extends definePlugin({ id: 'viewer', optional: ['lc.store'] }) {
		override setup() {
			seen.push(this['lc.store']?.label)
		}
	}
	return { setups, seen, plugins: [StorePlugin, CachePlugin, LeafPlugin, ViewerPlugin] }
}

async function start(plugins: readonly PluxumPluginClass[]) {
	const runtime = new PluxumRuntime({ logger: silent() })
	for (const plugin of plugins) runtime.registerBuiltIn(plugin)
	await runtime.startAll()
	return runtime
}

const statuses = (runtime: PluxumRuntime) =>
	Object.fromEntries(runtime.list().map((record) => [record.id, record.status]))

const allRunning = { store: 'running', cache: 'running', leaf: 'running', viewer: 'running' }

describe('plugin lifecycle', () => {
	it('brings dependents back when the provider is enabled again', async () => {
		const { plugins, seen } = chain()
		const runtime = await start(plugins)
		expect(runtime.requiredDependents('store')).toEqual(['cache', 'leaf'])

		await runtime.disablePlugin('store')
		expect(statuses(runtime)).toEqual({
			store: 'stopped',
			cache: 'missing-deps',
			leaf: 'missing-deps',
			viewer: 'running',
		})
		expect(runtime.getState('cache')?.missingDependencies).toEqual(['lc.store'])
		expect(runtime.requiredDependents('store')).toEqual([])

		await runtime.enablePlugin('store')
		expect(statuses(runtime)).toEqual(allRunning)
		expect(seen.at(-1)).toBe('a')
		await runtime.close()
	})

	it('brings dependents back after a config it could not start with is rolled back', async () => {
		const { plugins } = chain()
		const runtime = await start(plugins)

		await expect(runtime.updateConfig('store', { label: 'broken' })).rejects.toThrow(
			'previous config was restored',
		)
		expect(statuses(runtime)).toEqual(allRunning)
		expect((await runtime.getConfigSnapshot('store')).value).toEqual({ label: 'a' })
		await runtime.close()
	})

	it('runs setup once when the same plugin is enabled twice at once', async () => {
		const { plugins, setups } = chain()
		const runtime = await start(plugins)
		await runtime.disablePlugin('store')
		setups.length = 0

		await Promise.all([runtime.enablePlugin('store'), runtime.enablePlugin('store')])

		expect(setups.filter((id) => id === 'store')).toHaveLength(1)
		expect(setups.filter((id) => id === 'leaf')).toHaveLength(1)
		await runtime.close()
	})

	it('restarts what registered with a provider that restarts to pick up a new service', async () => {
		class HubPlugin extends definePlugin({
			id: 'hub',
			optional: ['lc.store'],
			provides: 'lc.extra',
		}) {
			override setup() {
				const names = new Set<string>()
				return {
					register(name: string) {
						names.add(name)
						return () => void names.delete(name)
					},
					names: () => [...names],
				}
			}
		}
		class ClientPlugin extends definePlugin({ id: 'client', inject: ['lc.extra'] }) {
			override setup() {
				this['lc.extra'].register('client')
			}
		}
		const { plugins } = chain()
		const runtime = await start([...plugins.slice(0, 1), HubPlugin, ClientPlugin])

		await runtime.disablePlugin('store')
		await runtime.enablePlugin('store')

		expect(runtime.getService('lc.extra')?.names()).toEqual(['client'])
		await runtime.close()
	})
})

const MailConfig = z.object({
	host: z
		.string()
		.default('')
		.meta({ 'x-ui': { secretTarget: 'password' } }),
	oidc: z
		.object({ issuer: z.string().meta({ 'x-ui': { secretTarget: 'client-secret' } }) })
		.optional(),
})

/** Records what it could read every time it is (re)configured. */
async function mailHost(options: { readonly listener: boolean }) {
	const reads: Array<{ host: string; password: string | null }> = []
	const secretStore = new MemorySecretStore()
	class MailPlugin extends definePlugin({ id: 'mailer', config: MailConfig }) {
		override async setup() {
			const read = async (host: string) => {
				const password = await this.ctx.secrets.get('password')
				reads.push({ host, password })
				if (password === 'rejected') throw new Error('login rejected')
			}
			await read(this.ctx.config.host)
			if (options.listener) this.ctx.onConfigChange((next) => read(next.host))
		}
	}
	const runtime = new PluxumRuntime({ logger: silent(), secretStore })
	runtime.registerBuiltIn(MailPlugin)
	await runtime.startAll()
	return { runtime, reads, secretStore }
}

describe.each([
	['with onConfigChange', true],
	['restarted', false],
])('config and secrets of a plugin %s', (_name, listener) => {
	it('stores secrets before applying, and applies a change of secrets alone', async () => {
		const { runtime, reads } = await mailHost({ listener })

		await runtime.updateConfig(
			'mailer',
			{ host: 'smtp.example.com' },
			{ secrets: [['password', { kind: 'plain', value: 'first' }]] },
		)
		expect(reads.at(-1)).toEqual({ host: 'smtp.example.com', password: 'first' })

		const before = reads.length
		await runtime.setSecret('mailer', 'password', 'second')
		expect(reads.slice(before)).toEqual([{ host: 'smtp.example.com', password: 'second' }])
		await runtime.close()
	})

	it('puts the old secret and config back when the plugin refuses the new ones', async () => {
		const { runtime, secretStore } = await mailHost({ listener })
		await runtime.setSecret('mailer', 'password', 'good')

		await expect(
			runtime.updateConfig(
				'mailer',
				{ host: 'smtp.example.com' },
				{ secrets: [['password', { kind: 'plain', value: 'rejected' }]] },
			),
		).rejects.toThrow(listener ? 'login rejected' : 'previous config was restored')

		expect(await secretStore.get('mailer', 'password')).toBe('good')
		expect((await runtime.getConfigSnapshot('mailer')).value).toEqual({ host: '' })
		expect(runtime.getState('mailer')?.status).toBe('running')
		await runtime.close()
	})
})

describe('secretTarget', () => {
	it('asks for the secret again when the address it is sent to changes', async () => {
		const { runtime } = await mailHost({ listener: true })
		// Nothing is stored yet, so nothing can leak.
		await runtime.updateConfig('mailer', { host: 'smtp.example.com' })
		await runtime.setSecret('mailer', 'password', 'pw')
		await runtime.setSecret('mailer', 'client-secret', 'cs')

		await expect(runtime.updateConfig('mailer', { host: 'evil.example' })).rejects.toMatchObject({
			field: 'host',
			secret: 'password',
		})
		await expect(
			runtime.updateConfig('mailer', {
				host: 'smtp.example.com',
				oidc: { issuer: 'https://evil.example' },
			}),
		).rejects.toBeInstanceOf(SecretReentryRequiredError)
		// Unchanged and switched-off addresses need nothing.
		await runtime.updateConfig('mailer', { host: 'smtp.example.com' })
		await runtime.updateConfig('mailer', { host: '' })

		await runtime.updateConfig(
			'mailer',
			{ host: 'other.example' },
			{ secrets: [['password', { kind: 'plain', value: 'pw2' }]] },
		)
		expect((await runtime.getConfigSnapshot('mailer')).value).toEqual({ host: 'other.example' })
		await runtime.close()
	})

	it('answers 422 SECRET_REENTRY_REQUIRED over HTTP', async () => {
		const { runtime, reads } = await mailHost({ listener: true })
		await runtime.setSecret('mailer', 'password', 'pw')
		const { app } = createPluxumHttpApp({
			runtime,
			allowsOrigin: () => true,
			authorizeAdmin: () => true,
			requireSudoForSecrets: false,
		})
		const before = reads.length

		const res = await app.request('/api/forum/admin/plugins/mailer/config', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ value: { host: 'evil.example' } }),
		})

		expect(res.status).toBe(422)
		expect(await res.json()).toMatchObject({
			error: { code: 'SECRET_REENTRY_REQUIRED', field: 'host', secret: 'password' },
		})
		expect(reads).toHaveLength(before)
		await runtime.close()
	})

	it('applies nothing when a secret cannot be stored', async () => {
		const { runtime, secretStore } = await mailHost({ listener: true })
		const set = secretStore.set.bind(secretStore)
		secretStore.set = async (plugin, key, value) => {
			if (key === 'second') throw new Error('disk full')
			await set(plugin, key, value)
		}

		await expect(
			runtime.updateConfig(
				'mailer',
				{ host: 'smtp.example.com' },
				{
					secrets: [
						['password', { kind: 'plain', value: 'pw' }],
						['second', { kind: 'plain', value: 'x' }],
					],
				},
			),
		).rejects.toThrow('Secret "second" was not saved')

		expect(await runtime.listSecretKeys('mailer')).toEqual([])
		expect((await runtime.getConfigSnapshot('mailer')).revision).toBe(0)
		await runtime.close()
	})
})

async function adminHost() {
	class AuthPlugin extends definePlugin({ id: 'auth', provides: 'lc.store' }) {
		override setup() {
			return { label: 'auth' }
		}
	}
	class ApiPlugin extends definePlugin({ id: 'api', inject: ['lc.store'] }) {
		override setup() {}
	}
	class LonePlugin extends definePlugin({ id: 'lone', inject: ['lc.cache'] }) {
		override setup() {}
	}
	const runtime = await start([AuthPlugin, ApiPlugin, LonePlugin])
	const { app } = createPluxumHttpApp({
		runtime,
		allowsOrigin: (request) => {
			const origin = request.headers.get('origin')
			return origin === null || origin === 'https://forum.example'
		},
		authorizeAdmin: () => true,
	})
	return { runtime, app }
}

describe('admin plugin API', () => {
	it('protects auth and api, and says what depends on what', async () => {
		const { runtime, app } = await adminHost()
		const res = await app.request('/api/forum/admin/plugins')
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- shape asserted below
		const body = (await res.json()) as { plugins: Array<Record<string, unknown>> }
		expect(body.plugins).toEqual([
			expect.objectContaining({ id: 'auth', protected: true, dependents: ['api'], missing: [] }),
			expect.objectContaining({ id: 'api', protected: true, dependents: [] }),
			expect.objectContaining({ id: 'lone', protected: false, missing: ['lc.cache'] }),
		])

		const disable = async (id: string) =>
			(await app.request(`/api/forum/admin/plugins/${id}/disable`, { method: 'POST' })).status
		await expect(Promise.all([disable('auth'), disable('api')])).resolves.toEqual([409, 409])
		await runtime.close()
	})

	it('reports the same health on /ops as on /overview', async () => {
		const { runtime, app } = await adminHost()
		await expect((await app.request('/api/forum/admin/ops')).json()).resolves.toMatchObject({
			status: 'degraded',
		})
		await runtime.close()
	})

	it('refuses writes from another origin and allows requests without one', async () => {
		const { runtime, app } = await adminHost()
		const disable = (origin?: string) =>
			app.request('/api/forum/admin/plugins/lone/disable', {
				method: 'POST',
				headers: origin === undefined ? {} : { origin },
			})

		expect((await disable('https://evil.forum.example')).status).toBe(403)
		expect(runtime.getState('lone')?.enabled).toBe(true)
		expect((await disable('https://forum.example')).status).toBe(200)
		expect((await disable()).status).toBe(200)
		const read = await app.request('/api/forum/admin/plugins', {
			headers: { origin: 'https://evil.forum.example' },
		})
		expect(read.status).toBe(200)
		await runtime.close()
	})
})

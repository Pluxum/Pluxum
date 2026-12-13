import { definePlugin, ServiceUnavailableError } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
	addKeyToKeyring,
	createKeyring,
	decryptSecret,
	encryptSecret,
	generateSecretKeyPair,
	PluxumRuntime,
	reencryptSecret,
	removeKeyFromKeyring,
	scanDestructiveSql,
	topoSortPlugins,
} from '../src/index'

interface CoreSvc {
	version(): number
}

interface FollowsSvc {
	following(id: string): boolean
}

interface HubSvc {
	registerThing(name: string): () => void
	things(): string[]
}

interface LeafSvc {
	read(): string
}

declare module '@pluxum/sdk' {
	interface Services {
		'rt.core': CoreSvc
		'rt.follows': FollowsSvc
		'rt.leaf': LeafSvc
		'rt.hub': HubSvc
	}
}

describe('@pluxum/runtime core mechanics', () => {
	it('toposorts inject and optional dependencies, reports missing deps and cycles', () => {
		const ok = topoSortPlugins([
			{ id: 'consumer', inject: ['core'], optional: ['opt'] },
			{ id: 'opt', inject: ['core'], provides: 'opt' },
			{ id: 'core', provides: 'core' },
		])
		expect(ok.missingDependencies).toEqual([])
		expect(ok.cycles).toEqual([])
		expect(ok.order.indexOf('core')).toBeLessThan(ok.order.indexOf('opt'))
		expect(ok.order.indexOf('opt')).toBeLessThan(ok.order.indexOf('consumer'))

		const missing = topoSortPlugins([
			{ id: 'tags', inject: ['forum'], provides: 'tagsSvc' },
			{ id: 'extra', inject: ['tagsSvc'] },
		])
		expect(missing.missingDependencies).toEqual([
			{ pluginId: 'tags', missingServices: ['forum'] },
			{ pluginId: 'extra', missingServices: ['tagsSvc'] },
		])

		const cyclic = topoSortPlugins([
			{ id: 'a', inject: ['b'], provides: 'a' },
			{ id: 'b', inject: ['a'], provides: 'b' },
		])
		expect(cyclic.cycles).toEqual(['a', 'b'])

		const dup = topoSortPlugins([
			{ id: 'p1', provides: 'cache' },
			{ id: 'p2', provides: 'cache' },
		])
		expect(dup.duplicateProviders).toEqual({ cache: ['p1', 'p2'] })
	})

	it('cascades restarts for both inject and optional dependents and proxies throw after stop', async () => {
		const events: string[] = []
		let coreGeneration = 0
		let followsGeneration = 0

		class CorePlugin extends definePlugin({ id: 'core', provides: 'rt.core' }) {
			setup(): CoreSvc {
				const gen = ++coreGeneration
				events.push(`core:start:${gen}`)
				this.ctx.onDispose(() => {
					events.push(`core:stop:${gen}`)
				})
				return { version: () => gen }
			}
		}

		class FollowsPlugin extends definePlugin({
			id: 'follows',
			inject: ['rt.core'],
			provides: 'rt.follows',
		}) {
			setup(): FollowsSvc {
				const gen = ++followsGeneration
				events.push(`follows:start:${gen}`)
				this.ctx.onDispose(() => {
					events.push(`follows:stop:${gen}`)
				})
				return { following: (id) => id === `u-${this['rt.core'].version()}` }
			}
		}

		class DigestPlugin extends definePlugin({
			id: 'digest',
			inject: ['rt.core'],
			optional: ['rt.follows'],
		}) {
			setup() {
				const hasFollows = this['rt.follows'] !== undefined
				events.push(`digest:start:follows=${String(hasFollows)}`)
				this.ctx.onDispose(() => {
					events.push('digest:stop')
				})
			}
		}

		const runtime = new PluxumRuntime()
		runtime.registerBuiltIn(DigestPlugin)
		runtime.registerBuiltIn(FollowsPlugin)
		runtime.registerBuiltIn(CorePlugin)

		await runtime.startAll()
		expect(events).toEqual(['core:start:1', 'follows:start:1', 'digest:start:follows=true'])

		const followsHandle = runtime.getService('rt.follows')
		if (
			typeof followsHandle !== 'object' ||
			followsHandle === null ||
			!('following' in followsHandle) ||
			typeof followsHandle.following !== 'function'
		) {
			throw new TypeError('Expected rt.follows service handle')
		}
		expect(followsHandle.following('u-1')).toBe(true)

		// Stopping follows stops follows and restarts optional-only dependent digest without follows.
		events.length = 0
		await runtime.stop('follows')
		expect(events).toEqual(['digest:stop', 'follows:stop:1', 'digest:start:follows=false'])
		expect(runtime.getState('follows')?.status).toBe('stopped')
		expect(runtime.getState('digest')?.status).toBe('running')

		// Starting follows again cascades a hot-restart of optional dependent digest so it sees follows.
		events.length = 0
		await runtime.start('follows')
		expect(events).toEqual(['digest:stop', 'follows:start:2', 'digest:start:follows=true'])

		// Reloading core cascades to both follows (inject) and digest (inject).
		events.length = 0
		await runtime.reload('core')
		expect(events[0]).toBe('digest:stop')
		expect(events[1]).toBe('follows:stop:2')
		expect(events[2]).toBe('core:stop:1')
		expect(events[3]).toBe('core:start:2')

		// Inject proxy throws ServiceUnavailableError when provider stops.
		let capturedProxy: CoreSvc | undefined
		class ReaderPlugin extends definePlugin({ id: 'reader', inject: ['rt.core'] }) {
			setup() {
				capturedProxy = this['rt.core']
			}
		}
		runtime.registerBuiltIn(ReaderPlugin)
		await runtime.start('reader')
		expect(capturedProxy?.version()).toBe(2)

		await runtime.stop('core')
		expect(() => capturedProxy?.version()).toThrow(ServiceUnavailableError)
	})

	it('withdraws what a stopped plugin registered with another, once', async () => {
		class HubPlugin extends definePlugin({ id: 'hub', provides: 'rt.hub' }) {
			setup(): HubSvc {
				const things = new Set<string>()
				return {
					registerThing(name) {
						if (things.has(name)) throw new Error(`duplicate ${name}`)
						things.add(name)
						return () => {
							if (!things.delete(name)) throw new Error(`withdrawn twice: ${name}`)
						}
					},
					things: () => [...things],
				}
			}
		}
		class UserPlugin extends definePlugin({ id: 'user', inject: ['rt.hub'] }) {
			setup() {
				this['rt.hub'].registerThing('auto')
				// Handing the disposer over by hand as well must not withdraw twice.
				this.ctx.onDispose(this['rt.hub'].registerThing('manual'))
			}
		}
		const runtime = new PluxumRuntime()
		runtime.registerBuiltIn(HubPlugin)
		runtime.registerBuiltIn(UserPlugin)
		await runtime.startAll()
		const hub = runtime.getService('rt.hub')
		expect(hub?.things()).toEqual(['auto', 'manual'])

		await runtime.stop('user')
		expect(runtime.getState('user')?.status).toBe('stopped')
		expect(hub?.things()).toEqual([])
		// Registering again after a restart works: nothing was left behind.
		await runtime.start('user')
		expect(hub?.things()).toEqual(['auto', 'manual'])
	})

	it('updates config via onConfigChange when registered, or auto hot-restarts otherwise', async () => {
		const HotConfig = z.object({ mode: z.string().default('fast') })
		const ColdConfig = z.object({ host: z.string().default('127.0.0.1') })

		let hotStarts = 0
		let hotObserved: Array<readonly [string, string]> = []
		let coldStarts = 0
		let coldCurrentHost = ''

		class HotPlugin extends definePlugin({ id: 'hot', config: HotConfig }) {
			setup() {
				hotStarts += 1
				this.ctx.onConfigChange((next, prev) => {
					hotObserved.push([prev.mode, next.mode])
				})
			}
		}

		class ColdPlugin extends definePlugin({ id: 'cold', config: ColdConfig }) {
			setup() {
				coldStarts += 1
				coldCurrentHost = this.ctx.config.host
			}
		}

		const runtime = new PluxumRuntime()
		runtime.registerBuiltIn(HotPlugin)
		runtime.registerBuiltIn(ColdPlugin)
		await runtime.startAll()

		expect(hotStarts).toBe(1)
		expect(coldStarts).toBe(1)
		expect(coldCurrentHost).toBe('127.0.0.1')

		await runtime.updateConfig('hot', { mode: 'turbo' })
		expect(hotStarts).toBe(1)
		expect(hotObserved).toEqual([['fast', 'turbo']])

		await runtime.updateConfig('cold', { host: '10.0.0.2' })
		expect(coldStarts).toBe(2)
		expect(coldCurrentHost).toBe('10.0.0.2')

		await expect(runtime.updateConfig('cold', { host: 123 })).rejects.toThrow(
			/Invalid plugin configuration/,
		)
	})

	it('isolates single-plugin setup failure and rolls back onDispose hooks', async () => {
		const cleanupOrder: string[] = []

		class BrokenPlugin extends definePlugin({ id: 'broken', provides: 'rt.leaf' }) {
			setup(): LeafSvc {
				this.ctx.onDispose(() => {
					cleanupOrder.push('first')
				})
				this.ctx.onDispose(() => {
					cleanupOrder.push('second')
				})
				throw new Error('boom during setup')
			}
		}

		class DependentPlugin extends definePlugin({ id: 'dependent', inject: ['rt.leaf'] }) {
			setup() {}
		}

		class HealthyPlugin extends definePlugin({ id: 'healthy' }) {
			setup() {}
		}

		const runtime = new PluxumRuntime()
		runtime.registerBuiltIn(BrokenPlugin)
		runtime.registerBuiltIn(DependentPlugin)
		runtime.registerBuiltIn(HealthyPlugin)

		await runtime.startAll()
		expect(runtime.getState('broken')?.status).toBe('failed')
		expect(runtime.getState('broken')?.error?.message).toBe('boom during setup')
		expect(cleanupOrder).toEqual(['second', 'first'])
		expect(runtime.getState('dependent')?.status).toBe('missing-deps')
		expect(runtime.getState('healthy')?.status).toBe('running')
	})

	it('encrypts secrets with jose X25519 JWE + AAD scope checks and rotates keyring zero-downtime', async () => {
		const k1 = await generateSecretKeyPair('k1')
		const k2 = await generateSecretKeyPair('k2')
		let keyring = createKeyring([k1], 'k1')

		const jwe = await encryptSecret(
			k1.publicJwk,
			k1.kid,
			{ pluginId: 'auth', secretKey: 'oidc.clientSecret' },
			'super-secret-value',
		)
		expect(jwe.split('.')).toHaveLength(5)

		const decrypted = await decryptSecret(
			keyring,
			{ pluginId: 'auth', secretKey: 'oidc.clientSecret' },
			jwe,
		)
		expect(decrypted).toBe('super-secret-value')

		// Confused-deputy protection: copying ciphertext to another plugin or key must fail.
		await expect(
			decryptSecret(keyring, { pluginId: 'evil', secretKey: 'oidc.clientSecret' }, jwe),
		).rejects.toThrow(/scope mismatch/)
		await expect(
			decryptSecret(keyring, { pluginId: 'auth', secretKey: 'otherKey' }, jwe),
		).rejects.toThrow(/scope mismatch/)

		// Rotate key: add k2, re-encrypt, remove k1.
		keyring = addKeyToKeyring(keyring, k2, true)
		const rotatedJwe = await reencryptSecret(
			keyring,
			{ pluginId: 'auth', secretKey: 'oidc.clientSecret' },
			jwe,
		)
		keyring = removeKeyFromKeyring(keyring, 'k1')

		await expect(
			decryptSecret(keyring, { pluginId: 'auth', secretKey: 'oidc.clientSecret' }, jwe),
		).rejects.toThrow(/unknown keyring kid/)

		const rotatedPlain = await decryptSecret(
			keyring,
			{ pluginId: 'auth', secretKey: 'oidc.clientSecret' },
			rotatedJwe,
		)
		expect(rotatedPlain).toBe('super-secret-value')
	})

	it('detects destructive SQL DDL while ignoring comments and string literals', () => {
		const sql = `
			-- DROP TABLE should_be_ignored;
			/* TRUNCATE also_ignored; */
			INSERT INTO plugin_tags.notes (body) VALUES ('DROP TABLE in_string');
			CREATE TABLE plugin_tags.items (id uuid PRIMARY KEY);
			ALTER TABLE plugin_tags.items DROP COLUMN legacy;
			ALTER TABLE plugin_tags.items ALTER COLUMN name TYPE varchar(128);
			DROP TABLE plugin_tags.old_cache;
		`
		const findings = scanDestructiveSql(sql)
		expect(findings.map((f) => f.kind)).toEqual(['drop-column', 'alter-column-type', 'drop-table'])
	})
})

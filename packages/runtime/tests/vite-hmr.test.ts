import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import type { PluxumRuntime } from '../src'
import {
	getOrCreateDevSingleton,
	pluxumRuntimeVite,
	type PluxumRuntimeReloadEvent,
} from '../src/vite'

const tempDirs: string[] = []

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function readGreeting(service: unknown): string {
	if (typeof service === 'object' && service !== null && 'greet' in service) {
		const greetFn = Reflect.get(service, 'greet')
		if (typeof greetFn === 'function') {
			return String(Reflect.apply(greetFn, service, []))
		}
	}
	throw new Error('Expected greeting service with greet() method')
}

async function waitForEvent(
	events: PluxumRuntimeReloadEvent[],
	predicate: (event: PluxumRuntimeReloadEvent) => boolean,
	timeoutMs = 10_000,
): Promise<PluxumRuntimeReloadEvent> {
	const deadline = Date.now() + timeoutMs
	const poll = async (): Promise<PluxumRuntimeReloadEvent> => {
		const found = events.find(predicate)
		if (found) return found
		if (Date.now() >= deadline) {
			throw new Error(`Timed out waiting for reload event. Saw: ${JSON.stringify(events)}`)
		}
		await delay(40)
		return poll()
	}
	return poll()
}

describe('@pluxum/runtime/vite single-process HMR (P0.3)', () => {
	it('preserves globalThis singletons, reloads modified plugins, cascades inject/optional dependents, and isolates failed migrations', async () => {
		const workDir = await mkdtemp(resolve(import.meta.dirname, '../../../../.pluxum-vite-hmr-'))
		tempDirs.push(workDir)

		const providerDir = resolve(workDir, 'plugins/provider')
		const reqDepDir = resolve(workDir, 'plugins/required-dep')
		const optDepDir = resolve(workDir, 'plugins/optional-dep')
		const migrationsDir = resolve(providerDir, 'migrations')
		await mkdir(migrationsDir, { recursive: true })
		await mkdir(reqDepDir, { recursive: true })
		await mkdir(optDepDir, { recursive: true })

		const sdkPath = resolve(import.meta.dirname, '../../sdk/src/index.ts')
		const runtimeEntryPath = resolve(import.meta.dirname, '../src/index.ts')

		const writeProvider = (version: number) =>
			writeFile(
				resolve(providerDir, 'index.ts'),
				`import { definePlugin } from ${JSON.stringify(sdkPath)}\n` +
					`const sym = Symbol.for('pluxum.test.hmrDisposed')\n` +
					`let disposed = Reflect.get(globalThis, sym)\n` +
					`if (!Array.isArray(disposed)) { disposed = []; Reflect.set(globalThis, sym, disposed) }\n` +
					`export default class ProviderPlugin extends definePlugin({ id: 'provider', provides: 'greeting' as never }) {\n` +
					`  setup() {\n` +
					`    this.ctx.onDispose(() => { (disposed as number[]).push(${version}) })\n` +
					`    return { greet: () => 'v${version}' }\n` +
					`  }\n` +
					`}\n`,
				'utf8',
			)

		await writeProvider(1)
		await writeFile(
			resolve(reqDepDir, 'index.ts'),
			`import { definePlugin } from ${JSON.stringify(sdkPath)}\n` +
				`export default class RequiredDepPlugin extends definePlugin({ id: 'req-dep', inject: ['greeting' as never] }) {\n` +
				`  setup() {\n` +
				`    const sym = Symbol.for('pluxum.test.reqStarts')\n` +
				`    let starts = Reflect.get(globalThis, sym)\n` +
				`    if (!Array.isArray(starts)) { starts = []; Reflect.set(globalThis, sym, starts) }\n` +
				`    const greeting = Reflect.get(this, 'greeting') as { greet(): string }\n` +
				`    starts.push(greeting.greet())\n` +
				`    return {}\n` +
				`  }\n` +
				`}\n`,
			'utf8',
		)
		await writeFile(
			resolve(optDepDir, 'index.ts'),
			`import { definePlugin } from ${JSON.stringify(sdkPath)}\n` +
				`export default class OptionalDepPlugin extends definePlugin({ id: 'opt-dep', optional: ['greeting' as never] }) {\n` +
				`  setup() {\n` +
				`    const sym = Symbol.for('pluxum.test.optStarts')\n` +
				`    let starts = Reflect.get(globalThis, sym)\n` +
				`    if (!Array.isArray(starts)) { starts = []; Reflect.set(globalThis, sym, starts) }\n` +
				`    const greeting = Reflect.get(this, 'greeting') as { greet(): string } | undefined\n` +
				`    starts.push(greeting?.greet() ?? 'none')\n` +
				`    return {}\n` +
				`  }\n` +
				`}\n`,
			'utf8',
		)

		// Bootstrap PluxumRuntime inside the same Vite SSR module graph as the dev server plugins.
		await writeFile(
			resolve(workDir, 'bootstrap.ts'),
			`import { PluxumRuntime } from ${JSON.stringify(runtimeEntryPath)}\n` +
				`import ProviderPlugin from './plugins/provider/index.ts'\n` +
				`import RequiredDepPlugin from './plugins/required-dep/index.ts'\n` +
				`import OptionalDepPlugin from './plugins/optional-dep/index.ts'\n` +
				`export async function boot() {\n` +
				`  const runtime = new PluxumRuntime()\n` +
				`  runtime.registerBuiltIn(ProviderPlugin)\n` +
				`  runtime.registerBuiltIn(RequiredDepPlugin)\n` +
				`  runtime.registerBuiltIn(OptionalDepPlugin)\n` +
				`  await runtime.startAll()\n` +
				`  return runtime\n` +
				`}\n`,
			'utf8',
		)

		const disposedSym = Symbol.for('pluxum.test.hmrDisposed')
		const reqStartsSym = Symbol.for('pluxum.test.reqStarts')
		const optStartsSym = Symbol.for('pluxum.test.optStarts')
		Reflect.deleteProperty(globalThis, disposedSym)
		Reflect.deleteProperty(globalThis, reqStartsSym)
		Reflect.deleteProperty(globalThis, optStartsSym)

		const poolA = getOrCreateDevSingleton('test:pgPool', () => ({ id: 'pool-1' }))
		const poolB = getOrCreateDevSingleton('test:pgPool', () => ({ id: 'pool-2' }))
		expect(poolA).toBe(poolB)

		const reloadEvents: PluxumRuntimeReloadEvent[] = []
		let shouldFailMigration = false
		let runtimeRef: PluxumRuntime | undefined

		const server = await createServer({
			root: workDir,
			logLevel: 'silent',
			server: { middlewareMode: true },
			plugins: [
				pluxumRuntimeVite({
					runtime: () => {
						if (!runtimeRef) throw new Error('Runtime not booted')
						return runtimeRef
					},
					plugins: [
						{
							id: 'provider',
							rootDir: providerDir,
							entryFile: resolve(providerDir, 'index.ts'),
							migrationsDir,
						},
						{ id: 'req-dep', rootDir: reqDepDir, entryFile: resolve(reqDepDir, 'index.ts') },
						{ id: 'opt-dep', rootDir: optDepDir, entryFile: resolve(optDepDir, 'index.ts') },
					],
					async runMigrations(_pluginId, dir) {
						if (shouldFailMigration) {
							throw new Error(`Migration aborted in ${dir}`)
						}
					},
					onReload(event) {
						reloadEvents.push(event)
					},
				}),
			],
		})

		try {
			const bootMod: unknown = await server.ssrLoadModule(resolve(workDir, 'bootstrap.ts'))
			const bootFn =
				typeof bootMod === 'object' && bootMod !== null ? Reflect.get(bootMod, 'boot') : undefined
			if (typeof bootFn !== 'function') {
				throw new Error('Missing boot() export')
			}
			const booted: unknown = await Reflect.apply(bootFn, bootMod, [])
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Vite SSR runner instance implements PluxumRuntime
			const runtime = booted as PluxumRuntime
			runtimeRef = runtime

			expect(readGreeting(runtime.getService('greeting'))).toBe('v1')
			expect(Reflect.get(globalThis, reqStartsSym)).toEqual(['v1'])
			expect(Reflect.get(globalThis, optStartsSym)).toEqual(['v1'])

			// Give chokidar a moment to reach 'ready'.
			await delay(200)

			// 1. Source edit triggers hot reload of provider + cascade to both req-dep and opt-dep.
			const epochBeforeEdit = runtime.getEpoch()
			await writeProvider(2)
			const sourceEvent = await waitForEvent(
				reloadEvents,
				(event) => event.pluginId === 'provider' && event.kind === 'source',
			)
			expect(sourceEvent.status).toBe('running')
			expect(sourceEvent.epoch).toBeGreaterThan(epochBeforeEdit)
			expect(readGreeting(runtime.getService('greeting'))).toBe('v2')
			expect(Reflect.get(globalThis, disposedSym)).toEqual([1])
			expect(Reflect.get(globalThis, reqStartsSym)).toEqual(['v1', 'v2'])
			expect(Reflect.get(globalThis, optStartsSym)).toEqual(['v1', 'v2'])
			// globalThis pool stays identical across HMR.
			expect(getOrCreateDevSingleton('test:pgPool', () => ({ id: 'pool-3' }))).toBe(poolA)

			// 2. Failing migration puts plugin in 'failed' state without crashing Vite server.
			shouldFailMigration = true
			await writeFile(resolve(migrationsDir, '0002_bad.sql'), 'DROP TABLE nonexistent;\n', 'utf8')
			const migEvent = await waitForEvent(
				reloadEvents,
				(event) => event.pluginId === 'provider' && event.kind === 'migration',
			)
			expect(migEvent.status).toBe('failed')
			expect(migEvent.error?.message).toContain('Migration aborted')
			expect(runtime.getState('provider')?.status).toBe('failed')
			expect(runtime.getService('greeting')).toBeUndefined()
		} finally {
			await server.close()
		}
	}, 20_000)
})

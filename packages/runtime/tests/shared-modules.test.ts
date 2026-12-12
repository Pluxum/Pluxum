import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const RUNTIME_ROOT = resolve(import.meta.dirname, '..')
const WORKSPACE_ROOT = resolve(RUNTIME_ROOT, '../..')
const SDK_ROOT = resolve(WORKSPACE_ROOT, 'packages/sdk')
const PROJECTS_PARENT = resolve(WORKSPACE_ROOT, '..')
const TMP_BASE = resolve(WORKSPACE_ROOT, 'node_modules/.cache/tmp')
const VP_BIN = resolve(WORKSPACE_ROOT, 'node_modules/.bin/vp')

const cleanupDirs: string[] = []

async function linkDeps(targetDir: string): Promise<void> {
	await mkdir(resolve(targetDir, 'node_modules/@pluxum'), { recursive: true })
	await symlink(SDK_ROOT, resolve(targetDir, 'node_modules/@pluxum/sdk'), 'dir')
	await symlink(RUNTIME_ROOT, resolve(targetDir, 'node_modules/@pluxum/runtime'), 'dir')

	await Promise.all(
		['better-result', 'drizzle-orm', 'zod', 'vite-plus'].map(async (dep) => {
			const source = resolve(SDK_ROOT, 'node_modules', dep)
			const dest = resolve(targetDir, 'node_modules', dep)
			await mkdir(dirname(dest), { recursive: true })
			await symlink(source, dest, 'dir')
		}),
	)
}

afterEach(async () => {
	await Promise.all(cleanupDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('P0.4: Node 24 module.registerHooks() single-instance shared modules', () => {
	it('loads an external packed plugin with no node_modules in a real Node 24 process and shares exact module instances', async () => {
		await mkdir(TMP_BASE, { recursive: true })
		const buildDir = await mkdtemp(resolve(TMP_BASE, 'p04-build-'))
		const isolatedDir = await mkdtemp(resolve(PROJECTS_PARENT, '.pluxum-p04-isolated-'))
		const runnerDir = await mkdtemp(resolve(RUNTIME_ROOT, 'node_modules/.tmp-p04-runner-'))
		cleanupDirs.push(buildDir, isolatedDir, runnerDir)

		await linkDeps(buildDir)
		await mkdir(resolve(buildDir, 'src'), { recursive: true })
		await mkdir(resolve(buildDir, 'migrations'), { recursive: true })

		await writeFile(
			resolve(buildDir, 'package.json'),
			`${JSON.stringify(
				{
					name: 'pluxum-plugin-hello',
					version: '0.1.0',
					type: 'module',
					exports: { '.': './dist/server.mjs' },
					dependencies: { zod: '^4.0.0' },
					peerDependencies: {
						'@pluxum/sdk': '*',
						'better-result': '*',
						'drizzle-orm': '*',
					},
					pluxum: { engine: '^1.0.0', entry: 'dist/server.mjs' },
				},
				null,
				2,
			)}\n`,
			'utf8',
		)
		await writeFile(
			resolve(buildDir, 'vite.config.ts'),
			`
import { defineConfig } from 'vite-plus'
import { BACKEND_SHARED_MODULES } from '@pluxum/sdk'
import { pluxumPackPlugin } from '@pluxum/sdk/build'

export default defineConfig({
	pack: {
		entry: { server: 'src/server.ts' },
		deps: { neverBundle: [...BACKEND_SHARED_MODULES], alwaysBundle: ['zod'] },
		plugins: [pluxumPackPlugin({ entryFile: 'src/server.ts' })],
		format: ['esm'],
		dts: false,
		clean: true,
	},
})
`,
			'utf8',
		)
		await writeFile(
			resolve(buildDir, 'migrations/0000_init.sql'),
			'CREATE TABLE plugin_hello.greetings (id text PRIMARY KEY);\n',
			'utf8',
		)
		await writeFile(
			resolve(buildDir, 'src/server.ts'),
			`
import { writeFileSync } from 'node:fs'
import { definePlugin, PLUGIN_SPEC, pluginSchema } from '@pluxum/sdk'
import { Result } from 'better-result'
import { eq } from 'drizzle-orm'
import { pgSchema, text } from 'drizzle-orm/pg-core'
import { z } from 'zod'

if (process.env.PLUXUM_P04_MARKER) {
	writeFileSync(process.env.PLUXUM_P04_MARKER, 'executed', 'utf8')
}

const helloSchema = pluginSchema('hello')
const greetings = helloSchema.table('greetings', { id: text('id').primaryKey() })
const Config = z.object({ prefix: z.string().default('hi') })

export default class HelloPlugin extends definePlugin({
	id: 'hello',
	provides: 'hello',
	config: Config,
	database: { greetings },
}) {
	setup() {
		const check = Config.safeParse({ prefix: this.ctx.config.prefix })
		return {
			greet(name) {
				return Result.ok(\`\${check.success ? check.data.prefix : 'hi'}, \${name}\`)
			},
			refs() {
				return {
					definePlugin,
					PLUGIN_SPEC,
					Result,
					eq,
					pgSchema,
					zodWorks: check.success,
				}
			},
		}
	}
}
`,
			'utf8',
		)

		await execFileAsync(VP_BIN, ['pack'], {
			cwd: buildDir,
			env: { ...process.env, TMPDIR: TMP_BASE },
		})

		// Copy ONLY package.json, dist/server.mjs, and migrations/ to an isolated directory outside pluxum.
		await cp(resolve(buildDir, 'package.json'), resolve(isolatedDir, 'package.json'))
		await mkdir(resolve(isolatedDir, 'dist'), { recursive: true })
		await cp(resolve(buildDir, 'dist/server.mjs'), resolve(isolatedDir, 'dist/server.mjs'))
		await cp(resolve(buildDir, 'migrations'), resolve(isolatedDir, 'migrations'), {
			recursive: true,
		})

		const markerFile = resolve(isolatedDir, 'top-level-executed.flag')
		const runnerScript = resolve(runnerDir, 'run.mjs')
		const runtimeDist = resolve(RUNTIME_ROOT, 'dist/index.mjs')
		const sdkDist = resolve(SDK_ROOT, 'dist/index.mjs')

		await writeFile(
			runnerScript,
			`
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import {
	PluxumRuntime,
	readPluginManifest,
	registerSharedModuleHooks,
} from ${JSON.stringify(runtimeDist)}
import * as hostSdk from ${JSON.stringify(sdkDist)}
import * as hostBetterResult from 'better-result'
import * as hostDrizzle from 'drizzle-orm'
import * as hostDrizzlePg from 'drizzle-orm/pg-core'

const isolatedDir = ${JSON.stringify(isolatedDir)}
const markerFile = ${JSON.stringify(markerFile)}

// 1. Static review MUST NOT execute any plugin JS.
const review = await readPluginManifest(isolatedDir)
assert.equal(review.manifest.pluxum.id, 'hello')
assert.equal(review.manifest.pluxum.provides, 'hello')
assert.equal(review.migrations.length, 1)
assert.equal(existsSync(markerFile), false)

// 2. Without registerSharedModuleHooks(), isolated plugin has no node_modules and MUST fail to resolve.
let unhookedErr
try {
	await import(pathToFileURL(review.entryPath).href + '?unhooked=1')
} catch (error) {
	unhookedErr = error
}
assert.ok(unhookedErr, 'expected import without registerSharedModuleHooks to fail')
assert.equal(unhookedErr.code, 'ERR_MODULE_NOT_FOUND')
assert.equal(existsSync(markerFile), false)

// 3. Register Node 24 synchronous module hooks and load external plugin into PluxumRuntime.
const hooks = registerSharedModuleHooks()
try {
	const runtime = new PluxumRuntime()
	await runtime.loadExternal(isolatedDir, { config: { prefix: '你好' } })
	assert.equal(existsSync(markerFile), true)

	await runtime.startAll()
	const state = runtime.getState('hello')
	assert.equal(state?.status, 'running')

	const service = runtime.getService('hello')
	assert.ok(service)

	const greeting = service.greet('Pluxum')
	assert.equal(greeting instanceof hostBetterResult.Ok, true)
	assert.equal(hostBetterResult.Result.isOk(greeting), true)
	assert.equal(greeting.isOk(), true)
	assert.equal(greeting.value, '你好, Pluxum')

	const refs = service.refs()
	assert.equal(refs.definePlugin, hostSdk.definePlugin)
	assert.equal(refs.PLUGIN_SPEC, hostSdk.PLUGIN_SPEC)
	assert.equal(refs.Result, hostBetterResult.Result)
	assert.equal(refs.eq, hostDrizzle.eq)
	assert.equal(refs.pgSchema, hostDrizzlePg.pgSchema)
	assert.equal(refs.zodWorks, true)

	console.log(JSON.stringify({ ok: true, value: greeting.value, sharedModules: Object.keys(hooks.resolved) }))
} finally {
	hooks.unregister()
}
`,
			'utf8',
		)

		const { stdout } = await execFileAsync(process.execPath, [runnerScript], {
			cwd: runnerDir,
			env: { ...process.env, PLUXUM_P04_MARKER: markerFile },
		})

		const parsed: unknown = JSON.parse(stdout.trim())
		expect(parsed).toEqual({
			ok: true,
			value: '你好, Pluxum',
			sharedModules: [
				'@pluxum/sdk',
				'@pluxum/sdk/web',
				'better-result',
				'drizzle-orm',
				'drizzle-orm/pg-core',
			],
		})
	}, 20_000)
})

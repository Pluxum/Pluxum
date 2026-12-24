import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { extractPluginMetadataFromSource } from '@pluxum/sdk/build'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const SDK_ROOT = resolve(import.meta.dirname, '..')
const WORKSPACE_ROOT = resolve(SDK_ROOT, '../..')
const TMP_BASE = resolve(WORKSPACE_ROOT, 'node_modules/.cache/tmp')
const TSDOWN_BIN = resolve(SDK_ROOT, 'node_modules/.bin/tsdown')
const OXLINT_BIN = resolve(WORKSPACE_ROOT, 'node_modules/.bin/oxlint')
const OXLINT_DIST = resolve(SDK_ROOT, 'dist/oxlint.mjs')

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
	await mkdir(TMP_BASE, { recursive: true })
	const dir = await mkdtemp(resolve(TMP_BASE, prefix))
	tempDirs.push(dir)
	return dir
}

async function linkSdkIntoFixture(fixtureDir: string): Promise<void> {
	const scopeDir = resolve(fixtureDir, 'node_modules/@pluxum')
	await mkdir(scopeDir, { recursive: true })
	await symlink(SDK_ROOT, resolve(scopeDir, 'sdk'), 'dir')
	await Promise.all(
		['better-result', 'drizzle-orm', 'zod', 'tsdown'].map(async (dep) => {
			const target = resolve(SDK_ROOT, 'node_modules', dep)
			const linkPath = resolve(fixtureDir, 'node_modules', dep)
			await mkdir(dirname(linkPath), { recursive: true })
			await symlink(target, linkPath, 'dir')
		}),
	)
}

function readExecErrorOutput(error: unknown): { code: number; output: string } {
	if (typeof error !== 'object' || error === null) {
		return { code: 1, output: String(error) }
	}
	const codeRaw: unknown = Reflect.get(error, 'code')
	const stdoutRaw: unknown = Reflect.get(error, 'stdout')
	const stderrRaw: unknown = Reflect.get(error, 'stderr')
	const messageRaw: unknown = Reflect.get(error, 'message')
	return {
		code: typeof codeRaw === 'number' ? codeRaw : 1,
		output: [stdoutRaw, stderrRaw, messageRaw]
			.filter((part): part is string => typeof part === 'string')
			.join('\n'),
	}
}

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('P0.6: tsdown pack metadata extraction and Oxlint isolation rules', () => {
	it('extracts static metadata from definePlugin({...}) via oxc-parser without execution', () => {
		const source = `
			import { definePlugin as createPlugin } from '@pluxum/sdk'
			import { z } from 'zod'
			import * as schema from './database'
			throw new Error('must never run during static extraction')
			export default class DemoPlugin extends createPlugin({
				id: 'demo-tags',
				inject: ['forum', 'api'],
				optional: ['follows'],
				provides: 'tags',
				config: z.object({ limit: z.number() }),
				database: schema,
			}) {
				setup() { return {} as never }
			}
		`
		const meta = extractPluginMetadataFromSource(source, 'server.ts')
		expect(meta).toEqual({
			id: 'demo-tags',
			inject: ['forum', 'api'],
			optional: ['follows'],
			provides: 'tags',
			hasDatabase: true,
			hasConfig: true,
		})
	})

	it('keeps definePlugin when @pluxum/sdk is split across value and type imports', () => {
		const valueThenType = `
			import { definePlugin } from '@pluxum/sdk'
			import type { PluginContext } from '@pluxum/sdk'
			export default class DemoPlugin extends definePlugin({ id: 'split-one' }) {
				setup(): void { const _ctx: PluginContext = this.ctx; void _ctx }
			}
		`
		expect(extractPluginMetadataFromSource(valueThenType, 'server.ts').id).toBe('split-one')

		const typeThenValue = `
			import type { PluginContext } from '@pluxum/sdk'
			import { definePlugin as makePlugin } from '@pluxum/sdk'
			import type { Services } from '@pluxum/sdk'
			export default class DemoPlugin extends makePlugin({ id: 'split-two' }) {
				setup(): void { const _ctx: PluginContext = this.ctx; void _ctx; void (0 as unknown as Services) }
			}
		`
		expect(extractPluginMetadataFromSource(typeThenValue, 'server.ts').id).toBe('split-two')
	})

	it('runs tsdown with pluxumPackPlugin and updates package.json#pluxum automatically', async () => {
		const fixtureDir = await makeTempDir('pack-ok-')
		await linkSdkIntoFixture(fixtureDir)
		await mkdir(resolve(fixtureDir, 'src'), { recursive: true })

		await writeFile(
			resolve(fixtureDir, 'package.json'),
			`${JSON.stringify(
				{
					name: 'pluxum-plugin-demo',
					version: '0.1.0',
					type: 'module',
					dependencies: { zod: '^4.0.0' },
					peerDependencies: { '@pluxum/sdk': '*', 'better-result': '*' },
					pluxum: { engine: '^1.0.0', category: 'content' },
				},
				null,
				2,
			)}\n`,
			'utf8',
		)
		await writeFile(
			resolve(fixtureDir, 'tsdown.config.mjs'),
			`
import { defineConfig } from 'tsdown'
import { BACKEND_SHARED_MODULES } from '@pluxum/sdk'
import { pluxumPackPlugin } from '@pluxum/sdk/build'

export default defineConfig({
	entry: { server: 'src/server.ts' },
	deps: { neverBundle: [...BACKEND_SHARED_MODULES], alwaysBundle: ['zod'] },
	plugins: [pluxumPackPlugin({ entryFile: 'src/server.ts' })],
	format: ['esm'],
	dts: false,
	clean: true,
})
`,
			'utf8',
		)
		await writeFile(
			resolve(fixtureDir, 'src/database.ts'),
			`import { pluginSchema } from '@pluxum/sdk'
export const schema = pluginSchema('demo')
`,
			'utf8',
		)
		await writeFile(
			resolve(fixtureDir, 'src/server.ts'),
			`import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { z } from 'zod'
import * as db from './database'

const Config = z.object({ enabled: z.boolean().default(true) })

export default class DemoPlugin extends definePlugin({
	id: 'demo',
	inject: ['forum'],
	optional: ['follows'],
	provides: 'demo',
	config: Config,
	database: db,
}) {
	setup() {
		return { ok: () => Result.ok(this.ctx.config.enabled) }
	}
}
`,
			'utf8',
		)

		await execFileAsync(TSDOWN_BIN, [], {
			cwd: fixtureDir,
			env: { ...process.env, TMPDIR: TMP_BASE },
		})

		const pkgRaw: unknown = JSON.parse(await readFile(resolve(fixtureDir, 'package.json'), 'utf8'))
		const pluxumField: unknown =
			typeof pkgRaw === 'object' && pkgRaw !== null ? Reflect.get(pkgRaw, 'pluxum') : undefined
		expect(pluxumField).toEqual({
			engine: '^1.0.0',
			category: 'content',
			id: 'demo',
			inject: ['forum'],
			optional: ['follows'],
			provides: 'demo',
			capabilities: { database: true },
		})
	})

	it('rejects tsdown when a shared host module is bundled or a .node addon is imported', async () => {
		const sharedDir = await makeTempDir('pack-shared-')
		await linkSdkIntoFixture(sharedDir)
		await mkdir(resolve(sharedDir, 'src'), { recursive: true })
		await writeFile(
			resolve(sharedDir, 'package.json'),
			JSON.stringify({ name: 'pluxum-plugin-bad-shared', version: '0.1.0', type: 'module' }),
		)
		await writeFile(
			resolve(sharedDir, 'tsdown.config.mjs'),
			`
import { defineConfig } from 'tsdown'
import { pluxumPackPlugin } from '@pluxum/sdk/build'

export default defineConfig({
	entry: { server: 'src/server.ts' },
	deps: { alwaysBundle: ['better-result'], neverBundle: ['@pluxum/sdk'] },
	plugins: [pluxumPackPlugin({ entryFile: 'src/server.ts' })],
	format: ['esm'],
	dts: false,
})
`,
		)
		await writeFile(
			resolve(sharedDir, 'src/server.ts'),
			`import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'

export default class BadSharedPlugin extends definePlugin({ id: 'bad-shared' }) {
	setup() { void Result.ok(1) }
}
`,
		)

		let sharedErr = ''
		try {
			await execFileAsync(TSDOWN_BIN, [], {
				cwd: sharedDir,
				env: { ...process.env, TMPDIR: TMP_BASE },
			})
		} catch (error: unknown) {
			sharedErr = readExecErrorOutput(error).output
		}
		expect(sharedErr).toContain('must remain external')

		const nativeDir = await makeTempDir('pack-node-')
		await linkSdkIntoFixture(nativeDir)
		await mkdir(resolve(nativeDir, 'src'), { recursive: true })
		await writeFile(
			resolve(nativeDir, 'package.json'),
			JSON.stringify({ name: 'pluxum-plugin-bad-node', version: '0.1.0', type: 'module' }),
		)
		await writeFile(resolve(nativeDir, 'src/addon.node'), 'not a real addon')
		await writeFile(
			resolve(nativeDir, 'tsdown.config.mjs'),
			`
import { defineConfig } from 'tsdown'
import { BACKEND_SHARED_MODULES } from '@pluxum/sdk'
import { pluxumPackPlugin } from '@pluxum/sdk/build'

export default defineConfig({
	entry: { server: 'src/server.ts' },
	deps: { neverBundle: [...BACKEND_SHARED_MODULES] },
	plugins: [pluxumPackPlugin({ entryFile: 'src/server.ts' })],
	format: ['esm'],
	dts: false,
})
`,
		)
		await writeFile(
			resolve(nativeDir, 'src/server.ts'),
			`import { definePlugin } from '@pluxum/sdk'
import './addon.node'

export default class BadNativePlugin extends definePlugin({ id: 'bad-native' }) {
	setup() {}
}
`,
		)

		let nativeErr = ''
		try {
			await execFileAsync(TSDOWN_BIN, [], {
				cwd: nativeDir,
				env: { ...process.env, TMPDIR: TMP_BASE },
			})
		} catch (error: unknown) {
			nativeErr = readExecErrorOutput(error).output
		}
		expect(nativeErr).toContain('native .node addons are forbidden')
	})

	it('catches cross-plugin internal and database imports via Oxlint JS plugin while allowing /types', async () => {
		const lintDir = await makeTempDir('oxlint-iso-')
		await mkdir(resolve(lintDir, 'plugins/alpha/src'), { recursive: true })
		await mkdir(resolve(lintDir, 'plugins/beta/src'), { recursive: true })
		await writeFile(resolve(lintDir, 'plugins/beta/src/secret.ts'), 'export const x = 1\n')
		await writeFile(resolve(lintDir, 'plugins/beta/src/database.ts'), 'export const t = 2\n')
		await writeFile(
			resolve(lintDir, '.oxlintrc.json'),
			JSON.stringify({
				jsPlugins: [{ name: 'pluxum', specifier: OXLINT_DIST }],
				rules: {
					'pluxum/no-cross-plugin-internal-import': 'error',
					'pluxum/no-cross-plugin-database-import': 'error',
				},
			}),
		)
		await writeFile(
			resolve(lintDir, 'plugins/alpha/src/index.ts'),
			`
import type { BetaApi } from '@pluxum/beta/types'
import { x } from '../../beta/src/secret'
import { t } from '../../beta/src/database'
import { helper } from '@pluxum/beta/src/internal'

export type { BetaApi }
export const used = [x, t, helper]
`,
		)

		let output = ''
		let exitCode = 0
		try {
			const res = await execFileAsync(OXLINT_BIN, ['plugins/alpha/src/index.ts'], {
				cwd: lintDir,
				env: { ...process.env, TMPDIR: TMP_BASE, NO_COLOR: '1' },
			})
			output = `${res.stdout}\n${res.stderr}`
		} catch (error: unknown) {
			const err = readExecErrorOutput(error)
			exitCode = err.code
			output = err.output
		}

		expect(exitCode).not.toBe(0)
		expect(output).toContain('pluxum(no-cross-plugin-internal-import)')
		expect(output).toContain('pluxum(no-cross-plugin-database-import)')
		expect(output).not.toContain('must not import internal module "@pluxum/beta/types"')
		// Match rule diagnostic headers across oxlint output versions (`x` / `×` / `error`).
		expect(output.match(/pluxum\(no-cross-plugin-(?:internal|database)-import\):/g)).toHaveLength(3)
	})
})

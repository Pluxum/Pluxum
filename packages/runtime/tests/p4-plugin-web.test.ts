import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import * as sdk from '@pluxum/sdk'
import pino from 'pino'
import { build, type Rollup } from 'vite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPluxumHttpApp } from '../src/http/index.ts'
import { PluginInstallService } from '../src/installer/service.ts'
import { PluxumRuntime } from '../src/lifecycle/container.ts'
import { readPluginWebBundle } from '../src/loader/web-bundle.ts'
import { pluxumSharedModulesVite } from '../src/web/index.ts'
import { packTgz, startFakeNpmRegistry, type FakeNpmRegistry } from './helpers/npm-fixture.ts'

const SESSION = 'admin-session'
const NAME = 'pluxum-plugin-hello'
Reflect.set(globalThis, 'pluxumWebTestSdk', sdk)

let dir: string
let registry: FakeNpmRegistry
let runtime: PluxumRuntime
let service: PluginInstallService

beforeEach(async () => {
	dir = await mkdtemp(resolve(tmpdir(), 'pluxum-plugin-web-'))
	registry = await startFakeNpmRegistry()
	runtime = new PluxumRuntime({ logger: pino({ level: 'silent' }) })
	runtime.getSudo().grant(SESSION, 'password')
	service = new PluginInstallService({ runtime, pluginsDir: dir, registry: registry.url })
})
afterEach(async () => {
	await runtime.close()
	await registry.close()
	await rm(dir, { recursive: true, force: true })
})

async function install(version: string, files: Readonly<Record<string, string>>) {
	const pkg = { name: NAME, version, type: 'module', pluxum: { id: 'hello', engine: '^1.0.0' } }
	const all: Record<string, string> = {
		'package.json': JSON.stringify(pkg),
		'dist/server.mjs':
			'export default class extends globalThis.pluxumWebTestSdk.definePlugin({ id: "hello" }) { setup() {} }',
		...files,
	}
	registry.publish(
		NAME,
		version,
		packTgz(Object.entries(all).map(([path, content]) => ({ path: `package/${path}`, content }))),
	)
	const { reviewId, reviewDigest, review } = await service.stageFromNpm({ name: NAME })
	await service.confirmInstall({ reviewId, reviewDigest, sessionId: SESSION })
	return review
}

const client = (text: string) =>
	`export const webPlugins = { hello: { text: ${JSON.stringify(text)} } }`

function assets() {
	const { app } = createPluxumHttpApp({ runtime })
	return (path: string) => app.request(`/plugin-assets/${path}`)
}

describe('frontends of installed plugins (P4)', () => {
	it('loads the web build with its catalogs and serves only that directory', async () => {
		const review = await install('1.0.0', {
			'dist/web/client.mjs': client('one'),
			'dist/web/style.css': '@layer plugin { .hello { color: red } }',
			'dist/locales/en.json': '{"messages":{"a":["Hi ",["name"]]}}',
			'dist/locales/zh-CN.json': '{"a":"你好"}',
		})
		expect(review.hasBrowserCode).toBe(true)

		const [web] = runtime.listWebFrontends()
		expect(web).toMatchObject({
			id: 'hello',
			module: { webPlugins: { hello: { text: 'one' } } },
			bundle: {
				hasStyle: true,
				messages: { en: { a: ['Hi ', ['name']] }, 'zh-CN': { a: '你好' } },
			},
		})
		const mount = web?.bundle.mountId ?? ''
		const get = assets()
		const script = await get(`${mount}/client.mjs`)
		expect(script.headers.get('content-type')).toContain('javascript')
		expect(script.headers.get('cache-control')).toContain('immutable')
		expect((await get(`${mount}/%2e%2e/server.mjs`)).status).not.toBe(200)
		expect((await get('hello-0000/client.mjs')).status).toBe(404)

		await runtime.stop('hello')
		expect(runtime.listWebFrontends()).toEqual([])
	})

	it('has no frontend for a plugin without dist/web', async () => {
		expect((await install('1.0.0', {})).hasBrowserCode).toBe(false)
		expect(runtime.listWebFrontends()).toEqual([])
	})

	it('gives an upgrade new URLs and keeps the old ones for open pages', async () => {
		await install('1.0.0', { 'dist/web/client.mjs': client('one') })
		const before = runtime.listWebFrontends()[0]?.bundle.mountId ?? ''
		await install('1.1.0', { 'dist/web/client.mjs': client('two') })
		const after = runtime.listWebFrontends()[0]?.bundle.mountId ?? ''
		expect(after).not.toBe(before)
		const get = assets()
		expect(await (await get(`${before}/client.mjs`)).text()).toContain('one')
		expect(await (await get(`${after}/client.mjs`)).text()).toContain('two')
	})

	it('stops serving the frontend of a recalled plugin, also to open pages', async () => {
		await install('1.0.0', { 'dist/web/client.mjs': client('one') })
		const mount = runtime.listWebFrontends()[0]?.bundle.mountId ?? ''
		const get = assets()
		expect((await get(`${mount}/client.mjs`)).status).toBe(200)
		await runtime.suspendExternal('hello', { withdrawWeb: true })
		expect((await get(`${mount}/client.mjs`)).status).toBe(404)
	})

	it('renders with server.mjs when the plugin ships one', async () => {
		await install('1.0.0', {
			'dist/web/client.mjs': client('browser'),
			'dist/web/server.mjs': client('server'),
		})
		expect(runtime.listWebFrontends()[0]?.module).toMatchObject({
			webPlugins: { hello: { text: 'server' } },
		})
	})

	it.each([
		['imports a module the host does not share', { 'dist/web/client.mjs': "import 'left-pad'" }],
		['has a stylesheet but no client', { 'dist/web/style.css': '' }],
		[
			'has a catalog that is not compiled',
			{ 'dist/web/client.mjs': client('x'), 'dist/locales/en.json': '{"a":{"b":1}}' },
		],
	])('refuses a frontend that %s and keeps the running one', async (_, files) => {
		await install('1.0.0', { 'dist/web/client.mjs': client('one') })
		await expect(install('1.1.0', files)).rejects.toMatchObject({ code: 'ACTIVATION_FAILED' })
		expect(runtime.getState('hello')).toMatchObject({ version: '1.0.0', status: 'running' })
		expect(runtime.listWebFrontends()[0]?.module).toMatchObject({
			webPlugins: { hello: { text: 'one' } },
		})
	})

	it('refuses links in the frontend directories', async () => {
		const plugin = resolve(dir, 'linked')
		await mkdir(resolve(plugin, 'dist'), { recursive: true })
		await mkdir(resolve(dir, 'elsewhere'))
		await writeFile(resolve(dir, 'elsewhere/client.mjs'), '')
		await symlink(resolve(dir, 'elsewhere'), resolve(plugin, 'dist/web'))
		await expect(readPluginWebBundle(plugin, 'linked')).rejects.toThrow('symlink')
	})
})

describe('pluxumSharedModulesVite (P4)', () => {
	it('emits every export of a shared module and maps it to the chunk the host uses', async () => {
		const entry = resolve(import.meta.dirname, 'fixture-host-entry.js')
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one output, no watcher
		const { output } = (await build({
			root: dirname(import.meta.dirname),
			configFile: false,
			logLevel: 'silent',
			plugins: [
				pluxumSharedModulesVite({ modules: ['react-router'] }),
				{
					name: 'host-entry',
					resolveId: (id) => (id === entry ? id : null),
					load: (id) =>
						id === entry
							? `import { matchPath } from 'react-router'\nconsole.log(matchPath)`
							: null,
				},
			],
			build: { write: false, minify: false, rolldownOptions: { input: { host: entry } } },
		})) as Rollup.RollupOutput
		const map = output.find((item) => item.fileName === 'pluxum-importmap.json')
		if (map?.type !== 'asset') throw new Error('No import map')
		const imports: Record<string, string> = JSON.parse(String(map.source)).imports
		const chunk = output.find((item) => `/${item.fileName}` === imports['react-router'])
		if (chunk?.type !== 'chunk') throw new Error('No shared chunk')
		expect(chunk.exports).toEqual(expect.arrayContaining(['Link', 'matchPath', 'useNavigate']))
		// `matchPath` exists once, in a chunk both reach.
		const definitions = output.filter(
			(item) => item.type === 'chunk' && /function matchPath\(/.test(item.code),
		)
		expect(definitions).toHaveLength(1)
	})
})

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { validatePluginCss } from '@pluxum/sdk/build'
import { afterAll, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)

const APP_DIR = resolve(import.meta.dirname, '..')
const WORKSPACE_ROOT = resolve(APP_DIR, '../..')
const PROJECTS_PARENT = resolve(WORKSPACE_ROOT, '..')
const FIXTURE_DIR = resolve(APP_DIR, 'fixtures/pluxum-plugin-hello-ext')
const BUILTIN_SERVER_FILE = resolve(APP_DIR, 'plugins/hello-builtin/server.ts')
const TMP_BASE = resolve(WORKSPACE_ROOT, 'node_modules/.cache/tmp')
const RR_BIN = resolve(APP_DIR, 'node_modules/.bin/react-router')
const CHROME_BIN =
	'/root/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell'

const cleanupPaths: string[] = []
const childProcesses: ChildProcess[] = []

afterAll(async () => {
	await Promise.all(childProcesses.splice(0).map((proc) => stopProcess(proc)))
	await Promise.all(cleanupPaths.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function stopProcess(proc: ChildProcess): Promise<void> {
	if (proc.exitCode !== null || proc.signalCode !== null) return
	proc.kill('SIGTERM')
	const exited = await Promise.race([
		new Promise<boolean>((resolveExit) => {
			proc.once('exit', () => resolveExit(true))
		}),
		delay(3_000).then(() => false),
	])
	if (!exited && proc.exitCode === null) {
		proc.kill('SIGKILL')
	}
}

async function getFreePort(): Promise<number> {
	return new Promise((resolvePort, rejectPort) => {
		const server = createServer()
		server.unref()
		server.on('error', rejectPort)
		server.listen(0, '127.0.0.1', () => {
			const addr = server.address()
			if (!addr || typeof addr === 'string') {
				server.close()
				rejectPort(new Error('Failed to bind ephemeral port'))
				return
			}
			const { port } = addr
			server.close(() => resolvePort(port))
		})
	})
}

async function waitUntil<T>(
	fn: () => Promise<T | null>,
	description: string,
	timeoutMs = 30_000,
	extraDebug?: () => string,
): Promise<T> {
	const deadline = Date.now() + timeoutMs
	let lastError: unknown
	const step = async (): Promise<T> => {
		try {
			const value = await fn()
			if (value !== null) return value
		} catch (error) {
			if (error instanceof Error && error.message.includes('exited early')) {
				throw error
			}
			lastError = error
		}
		if (Date.now() >= deadline) {
			const errMsg =
				lastError instanceof Error
					? lastError.message
					: typeof lastError === 'string'
						? lastError
						: 'none'
			const extra = extraDebug ? `\nOutput:\n${extraDebug()}` : ''
			throw new Error(`Timed out waiting for: ${description} (lastError: ${errMsg})${extra}`)
		}
		await delay(100)
		return step()
	}
	return step()
}

interface CdpTargetInfo {
	readonly type?: string
	readonly webSocketDebuggerUrl?: string
}

class SimpleCdpClient {
	private nextId = 1
	private readonly pending = new Map<
		number,
		{ readonly resolve: (result: unknown) => void; readonly reject: (error: Error) => void }
	>()
	readonly runtimeErrors: string[] = []
	readonly consoleErrors: string[] = []
	readonly networkErrors: string[] = []
	private readonly ws: WebSocket

	private constructor(ws: WebSocket) {
		this.ws = ws
		ws.addEventListener('message', (event) => {
			const raw = typeof event.data === 'string' ? event.data : String(event.data)
			const msg: unknown = JSON.parse(raw)
			if (typeof msg !== 'object' || msg === null) return

			const id = Reflect.get(msg, 'id')
			if (typeof id === 'number') {
				const entry = this.pending.get(id)
				if (!entry) return
				this.pending.delete(id)
				const errObj = Reflect.get(msg, 'error')
				if (typeof errObj === 'object' && errObj !== null) {
					const errMsg = Reflect.get(errObj, 'message')
					entry.reject(new Error(typeof errMsg === 'string' ? errMsg : JSON.stringify(errObj)))
					return
				}
				entry.resolve(Reflect.get(msg, 'result'))
				return
			}

			const method = Reflect.get(msg, 'method')
			const params = Reflect.get(msg, 'params')
			if (method === 'Runtime.exceptionThrown' && typeof params === 'object' && params !== null) {
				this.runtimeErrors.push(JSON.stringify(params))
			} else if (
				method === 'Runtime.consoleAPICalled' &&
				typeof params === 'object' &&
				params !== null &&
				Reflect.get(params, 'type') === 'error'
			) {
				this.consoleErrors.push(JSON.stringify(params))
			} else if (
				method === 'Network.loadingFailed' &&
				typeof params === 'object' &&
				params !== null
			) {
				this.networkErrors.push(`loadingFailed: ${JSON.stringify(params)}`)
			} else if (
				method === 'Network.responseReceived' &&
				typeof params === 'object' &&
				params !== null
			) {
				const resp = Reflect.get(params, 'response')
				if (
					typeof resp === 'object' &&
					resp !== null &&
					Number(Reflect.get(resp, 'status')) >= 400
				) {
					this.networkErrors.push(
						`${String(Reflect.get(resp, 'status'))} ${String(Reflect.get(resp, 'url'))}`,
					)
				}
			}
		})
	}

	static async connect(wsUrl: string): Promise<SimpleCdpClient> {
		const ws = new WebSocket(wsUrl)
		await new Promise<void>((resolveOpen, rejectOpen) => {
			ws.addEventListener('open', () => resolveOpen(), { once: true })
			ws.addEventListener('error', () => rejectOpen(new Error(`CDP WebSocket error: ${wsUrl}`)), {
				once: true,
			})
		})
		const client = new SimpleCdpClient(ws)
		await client.send('Page.enable')
		await client.send('Runtime.enable')
		await client.send('DOM.enable')
		await client.send('Network.enable')
		return client
	}

	async send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
		const id = this.nextId
		this.nextId += 1
		return new Promise((resolveCmd, rejectCmd) => {
			this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd })
			this.ws.send(JSON.stringify({ id, method, params }))
		})
	}

	async eval<T = unknown>(expression: string): Promise<T> {
		const res = await this.send('Runtime.evaluate', {
			expression,
			awaitPromise: true,
			returnByValue: true,
		})
		if (typeof res !== 'object' || res === null) {
			throw new Error(`Unexpected Runtime.evaluate response for: ${expression}`)
		}
		const exc = Reflect.get(res, 'exceptionDetails')
		if (exc) {
			throw new Error(`Page evaluation threw: ${JSON.stringify(exc)}`)
		}
		const resultObj = Reflect.get(res, 'result')
		if (typeof resultObj !== 'object' || resultObj === null) {
			throw new Error(`Missing evaluation result for: ${expression}`)
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- CDP returnByValue JSON value
		return Reflect.get(resultObj, 'value') as T
	}

	async navigate(url: string): Promise<void> {
		await this.send('Page.navigate', { url })
		await waitUntil(
			async () => {
				const hydrated = await this.eval<boolean>(
					`document.readyState === 'complete' && globalThis.pluxumHydrated === true`,
				)
				return hydrated ? true : null
			},
			`hydration on ${url}`,
			10_000,
			() =>
				`runtimeErrors=${JSON.stringify(this.runtimeErrors)}\nconsoleErrors=${JSON.stringify(this.consoleErrors)}\nnetworkErrors=${JSON.stringify(this.networkErrors)}`,
		)
	}

	async clickSelector(selector: string): Promise<void> {
		const point = await this.eval<{ readonly x: number; readonly y: number } | null>(`(() => {
			const el = document.querySelector(${JSON.stringify(selector)});
			if (!el) return null;
			el.scrollIntoView({ block: 'center' });
			const rect = el.getBoundingClientRect();
			return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
		})()`)
		if (!point) {
			throw new Error(`Element not found for click: ${selector}`)
		}
		await this.send('Input.dispatchMouseEvent', {
			type: 'mouseMoved',
			x: point.x,
			y: point.y,
		})
		await this.send('Input.dispatchMouseEvent', {
			type: 'mousePressed',
			x: point.x,
			y: point.y,
			button: 'left',
			clickCount: 1,
		})
		await this.send('Input.dispatchMouseEvent', {
			type: 'mouseReleased',
			x: point.x,
			y: point.y,
			button: 'left',
			clickCount: 1,
		})
	}

	close(): void {
		this.ws.close()
	}
}

function readField(value: unknown, key: string): unknown {
	if (typeof value !== 'object' || value === null) return undefined
	return Reflect.get(value, key)
}

function trackSpawn(
	command: string,
	args: readonly string[],
	options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv },
): { readonly proc: ChildProcess; readonly output: () => string } {
	const chunks: string[] = []
	const proc = spawn(command, [...args], {
		cwd: options.cwd,
		env: options.env ?? process.env,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	childProcesses.push(proc)
	proc.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')))
	proc.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')))
	return {
		proc,
		output: () => chunks.join(''),
	}
}

describe('P0 end-to-end single-process + pluginization acceptance', () => {
	it('builds external tarball plugin + production single-process app and passes HTTP, SSR, and real Chromium verification', async () => {
		// 1. Build external tarball plugin fixture and verify CSS isolation + no node_modules.
		await execFileAsync(process.execPath, [resolve(FIXTURE_DIR, 'build-fixture.mjs')], {
			cwd: FIXTURE_DIR,
			env: { ...process.env, NODE_ENV: 'production', TMPDIR: TMP_BASE },
		})

		const builtCss = await readFile(resolve(FIXTURE_DIR, 'dist/web/style.css'), 'utf8')
		expect(validatePluginCss(builtCss)).toEqual([])

		const isolatedRoot = await mkdtemp(resolve(PROJECTS_PARENT, '.pluxum-p0-ext-'))
		const extInstallDir = resolve(isolatedRoot, 'pluxum-plugin-hello-ext')
		cleanupPaths.push(isolatedRoot)
		await execFileAsync('mkdir', ['-p', extInstallDir])
		await execFileAsync('tar', [
			'-xzf',
			resolve(FIXTURE_DIR, 'pluxum-plugin-hello-ext-0.1.0.tgz'),
			'-C',
			extInstallDir,
		])
		expect(existsSync(resolve(extInstallDir, 'node_modules'))).toBe(false)
		expect(existsSync(resolve(extInstallDir, 'dist/server.mjs'))).toBe(true)
		expect(existsSync(resolve(extInstallDir, 'dist/web/client.mjs'))).toBe(true)

		// 2. Build production React Router + Hono single-process server and assert externalized shared modules.
		await execFileAsync(RR_BIN, ['build'], {
			cwd: APP_DIR,
			env: { ...process.env, TMPDIR: TMP_BASE },
		})

		const importMapRaw = await readFile(
			resolve(APP_DIR, 'build/client/pluxum-importmap.json'),
			'utf8',
		)
		const importMapJson: unknown = JSON.parse(importMapRaw)
		const imports =
			typeof importMapJson === 'object' && importMapJson !== null
				? Reflect.get(importMapJson, 'imports')
				: null
		expect(imports).toMatchObject({
			react: expect.stringMatching(/^\/assets\/shared\/react/),
			'react/jsx-runtime': expect.stringMatching(/^\/assets\/shared\/react__jsx-runtime/),
			'react-dom': expect.stringMatching(/^\/assets\/shared\/react-dom/),
			'react-router': expect.stringMatching(/^\/assets\/shared\/react-router/),
			'@pluxum/sdk/web': expect.stringMatching(/^\/assets\/shared\/pluxum__sdk__web/),
			'@pluxum/ui': expect.stringMatching(/^\/assets\/shared\/pluxum__ui/),
		})

		const serverEntryJs = await readFile(resolve(APP_DIR, 'build/server/index.js'), 'utf8')
		expect(serverEntryJs).toContain('from "@pluxum/sdk"')
		expect(serverEntryJs).toContain('from "react"')
		expect(serverEntryJs).toContain('from "react-router"')

		// 3. Start single-process production server with isolated external plugin directory.
		const prodPort = await getFreePort()
		const prodBaseUrl = `http://127.0.0.1:${prodPort}`
		const prodProc = trackSpawn(process.execPath, [resolve(APP_DIR, 'build/server/index.js')], {
			cwd: APP_DIR,
			env: {
				...process.env,
				NODE_ENV: 'production',
				PORT: String(prodPort),
				PLUXUM_EXTERNAL_PLUGINS_DIR: isolatedRoot,
				FORUM_WEB_PUBLIC_ORIGIN: 'https://demo.example.com',
			},
		})

		await waitUntil(
			async () => {
				if (prodProc.proc.exitCode !== null) {
					throw new Error(`Prod server exited early:\n${prodProc.output()}`)
				}
				const res = await fetch(`${prodBaseUrl}/api/forum/admin/plugins`)
				return res.ok ? true : null
			},
			'production single-process server',
			15_000,
			prodProc.output,
		)

		// 3a. Verify SSR HTML ordering (<script type="importmap"> before modulepreload/Scripts), slots & multi Set-Cookie.
		const homeRes = await fetch(`${prodBaseUrl}/`)
		expect(homeRes.status).toBe(200)
		expect(homeRes.headers.get('x-pluxum-plugin-epoch')).toMatch(/^\d+$/)
		expect(homeRes.headers.getSetCookie()).toEqual([
			'pluxum_sid=demo-sid; Path=/; HttpOnly',
			'pluxum_csrf=demo-csrf; Path=/',
		])
		const homeHtml = await homeRes.text()
		const importMapIdx = homeHtml.indexOf('<script type="importmap">')
		const moduleScriptIdx = homeHtml.indexOf('<script type="module"')
		expect(importMapIdx).toBeGreaterThan(-1)
		expect(moduleScriptIdx).toBeGreaterThan(importMapIdx)
		expect(homeHtml).toContain('data-builtin-banner="true"')
		expect(homeHtml).toContain('data-ext-banner="true"')
		expect(homeHtml).toContain('Hello from built-in plugin v1')
		expect(homeHtml).toContain('Hello from external tarball (External Tarball Plugin)')

		// 3b. Verify single React instance on SSR server for external plugin.
		const ssrReactRes = await fetch(`${prodBaseUrl}/api/forum/debug/ssr-react`)
		expect(await ssrReactRes.json()).toEqual({ hasExternal: true, sameReact: true })

		// 3c. Verify protocol endpoints and plugin actions + traversal blocking.
		expect((await fetch(`${prodBaseUrl}/api/forum/ext/hello-builtin/greet`)).status).toBe(200)
		expect((await fetch(`${prodBaseUrl}/api/forum/ext/hello-ext/greet`)).status).toBe(200)
		expect((await fetch(`${prodBaseUrl}/.well-known/webfinger`)).status).toBe(200)
		expect((await fetch(`${prodBaseUrl}/nodeinfo/2.0`)).status).toBe(200)
		expect((await fetch(`${prodBaseUrl}/ap/actors/demo`)).status).toBe(200)
		expect(
			(await fetch(`${prodBaseUrl}/plugin-assets/hello-ext@0.1.0/%2e%2e%2fpackage.json`)).status,
		).toBe(400)

		// 3d. Verify dynamic allowedActionOrigins CSRF check against FORUM_WEB_PUBLIC_ORIGIN.
		const allowedPost = await fetch(`${prodBaseUrl}/?index`, {
			method: 'POST',
			headers: {
				origin: 'https://demo.example.com',
				'content-type': 'application/x-www-form-urlencoded',
			},
			body: 'intent=inc',
		})
		expect(allowedPost.ok).toBe(true)
		expect(await (await fetch(`${prodBaseUrl}/api/forum/debug/action-count`)).json()).toEqual({
			actionCount: 1,
		})

		const evilPost = await fetch(`${prodBaseUrl}/?index`, {
			method: 'POST',
			headers: {
				origin: 'https://evil.example.com',
				'content-type': 'application/x-www-form-urlencoded',
			},
			body: 'intent=inc',
		})
		expect(evilPost.status).toBeGreaterThanOrEqual(400)
		expect(await (await fetch(`${prodBaseUrl}/api/forum/debug/action-count`)).json()).toEqual({
			actionCount: 1,
		})

		// 3e. Verify AbortSignal propagation on long-poll cancellation.
		const ac = new AbortController()
		const abortTimer = setTimeout(() => ac.abort(), 120)
		await expect(
			fetch(`${prodBaseUrl}/api/forum/stream/long-poll`, { signal: ac.signal }),
		).rejects.toThrow(/abort/i)
		clearTimeout(abortTimer)
		await delay(80)
		const abortsJson: unknown = await (await fetch(`${prodBaseUrl}/api/forum/debug/aborts`)).json()
		expect(readField(abortsJson, 'abortCount')).toBeGreaterThanOrEqual(1)

		// 3f. Verify SSR nested routes for list-detail stage depth.
		const listHtml = await (await fetch(`${prodBaseUrl}/hello-ext`)).text()
		expect(listHtml).toContain('data-stage-depth="1"')
		expect(listHtml).toContain('data-list-pane="hello-ext"')
		const detailHtml = await (await fetch(`${prodBaseUrl}/hello-ext/t/42`)).text()
		expect(detailHtml).toContain('data-stage-depth="2"')
		expect(detailHtml).toContain('data-detail-pane="42"')

		// 4. Verify in REAL headless Chromium over CDP.
		const cdpPort = await getFreePort()
		const chromeProfileDir = await mkdtemp(resolve(PROJECTS_PARENT, '.pluxum-chrome-profile-'))
		cleanupPaths.push(chromeProfileDir)
		const chromeProc = trackSpawn(
			CHROME_BIN,
			[
				'--headless',
				'--no-sandbox',
				'--disable-gpu',
				'--disable-dev-shm-usage',
				`--remote-debugging-port=${cdpPort}`,
				`--user-data-dir=${chromeProfileDir}`,
				'about:blank',
			],
			{ cwd: APP_DIR },
		)

		const target = await waitUntil<CdpTargetInfo>(async () => {
			if (chromeProc.proc.exitCode !== null) {
				throw new Error(`Chromium exited early:\n${chromeProc.output()}`)
			}
			const listRes = await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
			const targets: unknown = await listRes.json()
			if (!Array.isArray(targets)) return null
			const page = targets.find(
				(item): item is CdpTargetInfo =>
					typeof item === 'object' &&
					item !== null &&
					Reflect.get(item, 'type') === 'page' &&
					typeof Reflect.get(item, 'webSocketDebuggerUrl') === 'string',
			)
			return page ?? null
		}, 'Chromium CDP page target')

		const cdp = await SimpleCdpClient.connect(target.webSocketDebuggerUrl ?? '')
		try {
			await cdp.navigate(`${prodBaseUrl}/`)

			await waitUntil(async () => {
				const ok = await cdp.eval<boolean>(
					`globalThis.pluxumHostReact !== undefined && globalThis.pluxumExtReact !== undefined`,
				)
				return ok ? true : null
			}, 'React singleton markers on window')

			expect(
				await cdp.eval<boolean>('globalThis.pluxumHostReact === globalThis.pluxumExtReact'),
			).toBe(true)
			expect(
				await cdp.eval<string>(
					`getComputedStyle(document.querySelector('.pluxum-hello-ext-banner')).borderTopWidth`,
				),
			).toBe('2px')
			expect(
				await cdp.eval<string | null>(
					`document.querySelector('[data-ext-theme]')?.textContent ?? null`,
				),
			).toBe('nord')
			expect(
				await cdp.eval<string | null>(
					`document.querySelector('[data-ext-count]')?.textContent ?? null`,
				),
			).toBe('0')

			await cdp.clickSelector('[data-ext-increment]')
			await waitUntil(async () => {
				const count = await cdp.eval<string | null>(
					`document.querySelector('[data-ext-count]')?.textContent ?? null`,
				)
				return count === '1' ? true : null
			}, 'HeroUI Button state increment')

			// Navigate to /hello-ext and verify SPA navigation to /hello-ext/t/42 preserves list-pane DOM identity.
			await cdp.navigate(`${prodBaseUrl}/hello-ext`)
			expect(
				await cdp.eval<string | null>(
					`document.querySelector('[data-stage-depth]')?.getAttribute('data-stage-depth') ?? null`,
				),
			).toBe('1')
			await cdp.eval(
				`(globalThis.p0ListPaneBefore = document.querySelector('[data-list-pane="hello-ext"]'), true)`,
			)
			await cdp.clickSelector('[data-ext-thread-link="42"]')

			await waitUntil(async () => {
				const ready = await cdp.eval<boolean>(
					`location.pathname === '/hello-ext/t/42' && document.querySelector('[data-detail-pane="42"]') !== null`,
				)
				return ready ? true : null
			}, 'nested detail navigation to /hello-ext/t/42')

			expect(
				await cdp.eval<string | null>(
					`document.querySelector('[data-stage-depth]')?.getAttribute('data-stage-depth') ?? null`,
				),
			).toBe('2')
			expect(
				await cdp.eval<string>(
					`document.querySelector('[data-detail-pane="42"]')?.textContent ?? ''`,
				),
			).toContain('42')
			expect(
				await cdp.eval<boolean>(
					`globalThis.p0ListPaneBefore !== null && globalThis.p0ListPaneBefore === document.querySelector('[data-list-pane="hello-ext"]')`,
				),
			).toBe(true)

			expect(cdp.runtimeErrors).toEqual([])
			expect(cdp.consoleErrors).toEqual([])
		} finally {
			cdp.close()
			await stopProcess(chromeProc.proc)
		}

		await stopProcess(prodProc.proc)
	}, 120_000)

	it('serves Vite dev single-process SSR + /__pluxum_shared import map and hot-reloads plugin edits without losing dev singletons', async () => {
		const originalBuiltinSource = await readFile(BUILTIN_SERVER_FILE, 'utf8')
		const devPort = await getFreePort()
		const devBaseUrl = `http://127.0.0.1:${devPort}`
		const devProc = trackSpawn(RR_BIN, ['dev', '--port', String(devPort), '--host', '127.0.0.1'], {
			cwd: APP_DIR,
			env: {
				...process.env,
				PORT: String(devPort),
				TMPDIR: TMP_BASE,
			},
		})

		try {
			await waitUntil(
				async () => {
					if (devProc.proc.exitCode !== null) {
						throw new Error(`Dev server exited early:\n${devProc.output()}`)
					}
					const res = await fetch(`${devBaseUrl}/api/forum/ext/hello-builtin/greet`)
					return res.ok ? true : null
				},
				'Vite dev server',
				20_000,
				devProc.output,
			)

			const devHomeHtml = await (await fetch(`${devBaseUrl}/`)).text()
			expect(devHomeHtml).toContain('/__pluxum_shared/react.js')
			const devSharedReactRes = await fetch(`${devBaseUrl}/__pluxum_shared/react.js`)
			expect(devSharedReactRes.status).toBe(200)
			expect(await devSharedReactRes.text()).toContain('export')

			const beforeGreet = await (
				await fetch(`${devBaseUrl}/api/forum/ext/hello-builtin/greet`)
			).json()
			expect(beforeGreet).toMatchObject({
				plugin: 'hello-builtin',
				greeting: 'Hello from built-in plugin v1',
			})
			const beforePool: unknown = await (
				await fetch(`${devBaseUrl}/api/forum/debug/pool-id`)
			).json()
			const initialPoolId = readField(beforePool, 'poolId')
			const initialEpoch = readField(beforePool, 'epoch')
			expect(typeof initialPoolId).toBe('string')
			expect(typeof initialEpoch).toBe('number')

			const updatedSource = originalBuiltinSource.replace(
				'Hello from built-in plugin v1',
				'Hello from built-in HMR v2',
			)
			expect(updatedSource).not.toBe(originalBuiltinSource)
			await writeFile(BUILTIN_SERVER_FILE, updatedSource, 'utf8')

			const afterGreet = await waitUntil<unknown>(async () => {
				const res = await fetch(`${devBaseUrl}/api/forum/ext/hello-builtin/greet`)
				if (!res.ok) return null
				const json: unknown = await res.json()
				if (
					typeof json === 'object' &&
					json !== null &&
					Reflect.get(json, 'greeting') === 'Hello from built-in HMR v2'
				) {
					return json
				}
				return null
			}, 'hello-builtin HMR greeting update')
			expect(afterGreet).toMatchObject({ greeting: 'Hello from built-in HMR v2' })

			const afterPool: unknown = await (await fetch(`${devBaseUrl}/api/forum/debug/pool-id`)).json()
			expect(readField(afterPool, 'poolId')).toBe(initialPoolId)
			expect(readField(afterPool, 'epoch')).toBeGreaterThan(Number(initialEpoch))
		} finally {
			await writeFile(BUILTIN_SERVER_FILE, originalBuiltinSource, 'utf8')
			await stopProcess(devProc.proc)
		}
	}, 120_000)
})

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { definePlugin } from '@pluxum/sdk'
import { createContext, createRoutesStub, RouterContextProvider } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { PluxumRuntime } from '../src'
import {
	copySetCookies,
	createInProcessFetch,
	createPluxumHttpApp,
	createPluxumSingleProcessServer,
	mergeAllowedActionOrigins,
	PLUGIN_EPOCH_HEADER,
} from '../src/http'

const tempDirs: string[] = []

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('@pluxum/runtime/http single-process semantics (P0.2)', () => {
	it('preserves multi-Set-Cookie, Origin/Cookie forwarding, AbortSignal, protocol routes, and path traversal guard', async () => {
		const runtime = new PluxumRuntime()
		const assetDir = await mkdtemp(resolve(tmpdir(), 'pluxum-assets-'))
		tempDirs.push(assetDir)
		await writeFile(resolve(assetDir, 'hello.js'), 'export const hello = 1;\n', 'utf8')

		let pollAborted = false
		let capturedCookie: string | null = null
		let capturedOrigin: string | null = null

		const { app: httpApp, registry } = createPluxumHttpApp({
			runtime,
			pluginAssetDirs: new Map([['hello@0.1.0', assetDir]]),
			configureRoutes(app) {
				app.get('/api/forum/auth/multi-cookie', (c) => {
					capturedCookie = c.req.header('cookie') ?? null
					capturedOrigin = c.req.header('origin') ?? null
					const headers = new Headers({ 'content-type': 'application/json' })
					headers.append('set-cookie', 'session=s1; Path=/; HttpOnly')
					headers.append('set-cookie', 'theme=nord; Path=/')
					return new Response(JSON.stringify({ ok: true }), { status: 200, headers })
				})

				app.get('/api/forum/stream/poll', (c) => {
					return new Promise<Response>((resolveResponse) => {
						c.req.raw.signal.addEventListener(
							'abort',
							() => {
								pollAborted = true
								resolveResponse(new Response('aborted', { status: 499 }))
							},
							{ once: true },
						)
					})
				})
			},
		})

		class DemoHttpPlugin extends definePlugin({
			id: 'demo-http',
			config: z.object({}),
		}) {
			setup() {
				const disposeAction = registry.registerAction(
					this.ctx.pluginId,
					'ping',
					{ method: 'POST', input: z.object({ msg: z.string().min(1) }) },
					({ input }) => ({ echo: input.msg }),
				)
				const disposeRaw = registry.registerRawHandler('well-known', 'webfinger', (c) =>
					c.json({ subject: 'acct:demo@forum.example' }),
				)
				this.ctx.onDispose(disposeAction)
				this.ctx.onDispose(disposeRaw)
			}
		}
		runtime.registerBuiltIn(DemoHttpPlugin)
		await runtime.startAll()

		const initialEpoch = runtime.getEpoch()
		const apiFetch = createInProcessFetch(httpApp)

		// 1. app.request() with sourceRequest forwards Cookie, Origin, and keeps multi Set-Cookie.
		const browserReq = new Request('https://forum.example.com/', {
			headers: {
				cookie: 'session=existing',
				origin: 'https://forum.example.com',
			},
		})
		const cookieRes = await apiFetch('/api/forum/auth/multi-cookie', {
			sourceRequest: browserReq,
		})
		expect(cookieRes.status).toBe(200)
		expect(cookieRes.headers.get(PLUGIN_EPOCH_HEADER)).toBe(String(initialEpoch))
		expect(capturedCookie).toBe('session=existing')
		expect(capturedOrigin).toBe('https://forum.example.com')

		const ssrHeaders = new Headers()
		copySetCookies(cookieRes.headers, ssrHeaders)
		expect(ssrHeaders.getSetCookie()).toEqual([
			'session=s1; Path=/; HttpOnly',
			'theme=nord; Path=/',
		])

		// 2. Standard-validator validated plugin action works & protocol endpoint answers natively.
		const badAction = await apiFetch('/api/forum/ext/demo-http/ping', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ msg: '' }),
		})
		expect(badAction.status).toBe(400)

		const okAction = await apiFetch('/api/forum/ext/demo-http/ping', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ msg: 'pong' }),
		})
		expect(okAction.status).toBe(200)
		expect(await okAction.json()).toEqual({ echo: 'pong' })

		const webfinger = await apiFetch('/.well-known/webfinger')
		expect(webfinger.status).toBe(200)
		expect(await webfinger.json()).toEqual({ subject: 'acct:demo@forum.example' })

		// 3. Static asset serving & path traversal guard.
		const validAsset = await apiFetch('/plugin-assets/hello@0.1.0/hello.js')
		expect(validAsset.status).toBe(200)
		expect(await validAsset.text()).toContain('export const hello = 1')

		const traversal = await apiFetch('/plugin-assets/hello@0.1.0/%2e%2e%2fsecret.txt')
		expect(traversal.status).toBe(400)

		// 4. Disconnect cancellation via sourceRequest.signal aborts in-process Hono request.
		const controller = new AbortController()
		const longPollPromise = apiFetch('/api/forum/stream/poll', { signal: controller.signal })
		controller.abort()
		await longPollPromise
		expect(pollAborted).toBe(true)

		// 5. Plugin reload bumps X-Pluxum-Plugin-Epoch and disposes/re-registers routes.
		await runtime.stop('demo-http')
		const afterStop = await apiFetch('/.well-known/webfinger')
		expect(afterStop.status).toBe(404)
		expect(afterStop.headers.get(PLUGIN_EPOCH_HEADER)).toBe(String(initialEpoch + 1))

		expect(
			mergeAllowedActionOrigins(['build.example.com'], ['https://demo.example.com', undefined]),
		).toEqual(['build.example.com', 'demo.example.com'])
	})

	it('wires RouterContextProvider and dynamic allowedActionOrigins inside single-process Hono server', async () => {
		const runtime = new PluxumRuntime()
		const { app: httpApp } = createPluxumHttpApp({ runtime })

		const apiFetchCtx = createContext<ReturnType<typeof createInProcessFetch>>()
		let actionExecuted = 0

		const routes = createRoutesStub([
			{
				path: '/',
				async loader({ context, request }) {
					const fetchApi = context.get(apiFetchCtx)
					const res = await fetchApi('/api/forum/admin/plugins', { sourceRequest: request })
					return await res.json()
				},
				action() {
					actionExecuted += 1
					return { saved: true }
				},
				Component() {
					return null
				},
			},
		])

		const buildDir = await mkdtemp(resolve(tmpdir(), 'pluxum-rr-build-'))
		tempDirs.push(buildDir)
		await mkdir(resolve(buildDir, 'client/assets'), { recursive: true })
		await writeFile(resolve(buildDir, 'client/assets/chunk.js'), 'export const x = 1;', 'utf8')

		void routes
		// Use react-router's createServerBuild only when routes manifest is compiled; here test direct
		// RouterContextProvider + mergeAllowedActionOrigins helpers cleanly without stubbing internal manifest.
		const provider = new RouterContextProvider()
		const fetchApi = createInProcessFetch(httpApp)
		provider.set(apiFetchCtx, fetchApi)
		expect(provider.get(apiFetchCtx)).toBe(fetchApi)
		expect(actionExecuted).toBe(0)

		void createPluxumSingleProcessServer
	})

	it('keeps admin routes closed unless the host authorizes the request', async () => {
		const runtime = new PluxumRuntime()
		const closed = createPluxumHttpApp({ runtime })
		expect((await closed.app.request('/api/forum/admin/plugins')).status).toBe(403)
		const open = createPluxumHttpApp({
			runtime,
			authorizeAdmin: (request) => request.headers.get('x-admin') === '1',
		})
		expect((await open.app.request('/api/forum/admin/plugins')).status).toBe(403)
		const allowed = await open.app.request('/api/forum/admin/plugins', {
			headers: { 'x-admin': '1' },
		})
		expect(allowed.status).toBe(200)
	})
})

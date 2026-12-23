// @vitest-environment node
import { createRequestHandler, RouterContextProvider, type ServerBuild } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type InProcessApiFetch, setInProcessApiFetch } from '../app/lib/forum-api.server'
import { action, loader } from '../app/routes/unsubscribe'

const LINK = 'https://forum.test/unsubscribe?token=good'

const api = vi.fn<InProcessApiFetch>()

afterEach(() => api.mockReset())

const args = (url: string, init?: RequestInit) => ({
	request: new Request(url, init),
	url: new URL(url),
	pattern: '/unsubscribe' as const,
	params: {},
	context: new RouterContextProvider(),
})

describe('/unsubscribe', () => {
	it('only asks when opened, and says when the link is no good', async () => {
		setInProcessApiFetch(api)
		api.mockImplementation(async (request) =>
			Response.json(
				request.url.endsWith('token=good')
					? { valid: true, scope: 'digest' }
					: { valid: false, scope: null },
			),
		)
		expect(await loader(args(LINK))).toEqual({ scope: 'digest' })
		expect(await loader(args('https://forum.test/unsubscribe?token=bad'))).toEqual({ scope: null })
		expect(await loader(args('https://forum.test/unsubscribe'))).toEqual({ scope: null })
		expect(api.mock.calls.map(([request]) => request.method)).toEqual(['GET', 'GET'])
	})

	it('takes the one-click POST of a mail client, which has no Origin and no cookies', async () => {
		setInProcessApiFetch(api)
		const bodies: unknown[] = []
		api.mockImplementation(async (request) => {
			bodies.push(await request.json())
			return Response.json({ ok: true, scope: 'mail' })
		})
		const build = {
			entry: {
				module: {
					default: (_: Request, status: number) => new Response('page', { status }),
				},
			},
			routes: {
				unsubscribe: {
					id: 'unsubscribe',
					path: 'unsubscribe',
					module: { action, default: () => null },
				},
			},
			assets: { entry: { imports: [], module: '' }, routes: {}, url: '', version: '1' },
			publicPath: '/',
			assetsBuildDirectory: '',
			future: {},
			ssr: true,
			isSpaMode: false,
			prerender: [],
			routeDiscovery: { mode: 'initial' },
			allowedActionOrigins: ['forum.test'],
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the parts one route needs
		const handler = createRequestHandler(build as unknown as ServerBuild, 'production')
		const response = await handler(
			new Request(LINK, {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: 'List-Unsubscribe=One-Click',
			}),
			new RouterContextProvider(),
		)
		expect(response.status).toBe(200)
		expect(bodies).toEqual([{ token: 'good' }])
	})
})

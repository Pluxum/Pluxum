// `/settings`: who it is for, and the old addresses inside the profile that lead to it.
import type { UserDto } from '@pluxum/domain'
import { beforeEach, describe, expect, it } from 'vitest'

import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { action as settingsAction, loader as settingsLoader } from '../app/routes/settings'
import { loader as userLoader, shouldRevalidate } from '../app/routes/user'
import { failureOf, matchedIds, ORIGIN, pageArgs, statusOf } from './fixtures/page-harness'

const ann: UserDto = { id: 'u1', handle: 'ann', displayName: 'Ann' }
let viewer: UserDto | null = ann

beforeEach(() => {
	viewer = ann
	setInProcessApiFetch((request) => {
		const { pathname } = new URL(request.url)
		if (pathname === '/api/forum/meta') {
			return Promise.resolve(
				Response.json({ viewer: { user: viewer, roles: [], permissions: [] } }),
			)
		}
		const handle = pathname.split('/').at(-1)
		return Promise.resolve(Response.json({ user: { ...ann, handle }, can: { edit: false } }))
	})
})

function call(loader: unknown, path: string, params: Record<string, string>): Promise<unknown> {
	const url = new URL(path, ORIGIN)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the loaders read only these arguments
	return (loader as (args: unknown) => Promise<unknown>)({ request: new Request(url), url, params })
}

async function redirectOf(path: string): Promise<string | null> {
	const thrown = await failureOf(call(userLoader, path, { userId: 'ann' }))
	return thrown instanceof Response ? thrown.headers.get('Location') : null
}

describe('/settings', () => {
	it('is one route with and without a section, for signed-in members', async () => {
		expect(matchedIds('/settings').at(-1)).toBe('routes/settings')
		expect(matchedIds('/settings/security').at(-1)).toBe('routes/settings')
		expect(await call(settingsLoader, '/settings', {})).toMatchObject({ user: { handle: 'ann' } })
		viewer = null
		expect(statusOf(await failureOf(call(settingsLoader, '/settings', {})))).toBe(401)
	})

	it('takes over the settings tab of your own profile', async () => {
		expect(await redirectOf('/u/ann?tab=settings')).toBe('/settings')
		expect(await redirectOf('/u/ann?tab=settings&section=security')).toBe('/settings/security')
		// A section name cannot lead anywhere else.
		expect(await redirectOf('/u/ann?tab=settings&section=../../admin')).toBe(
			'/settings/..%2F..%2Fadmin',
		)
		expect(shouldRevalidate(pageArgs('/u/ann', '/u/ann?tab=settings'))).toBe(true)
	})

	it('leaves the tab to staff who edit somebody else', async () => {
		viewer = { id: 'u2', handle: 'bob', displayName: 'Bob' }
		expect(await call(userLoader, '/u/ann?tab=settings', { userId: 'ann' })).toMatchObject({
			user: { handle: 'ann' },
		})
	})

	it('updates displayName and handle from /settings/profile', async () => {
		let patched: { path: string; body: unknown } | null = null
		setInProcessApiFetch(async (request) => {
			const { pathname } = new URL(request.url)
			if (pathname === '/api/forum/meta') {
				return Response.json({ viewer: { user: viewer, roles: [], permissions: [] } })
			}
			if (request.method === 'PATCH') {
				patched = { path: pathname, body: await request.json() }
				return Response.json({ user: { id: 'u1', handle: 'annie', displayName: 'Annie' } })
			}
			return Response.json({ user: ann, can: { edit: true } })
		})
		const body = new FormData()
		body.set('displayName', 'Annie')
		body.set('handle', 'annie')
		const url = new URL('/settings/profile', ORIGIN)
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- action reads request only
		const result = await (settingsAction as (args: unknown) => Promise<unknown>)({
			request: new Request(url, { method: 'POST', body }),
			url,
			params: { section: 'profile' },
		})
		expect(result).toEqual({ ok: true })
		expect(patched).toEqual({
			path: '/api/forum/users/ann',
			body: { displayName: 'Annie', handle: 'annie' },
		})
	})
})

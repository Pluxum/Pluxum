import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { elysia } from '@pluxel/services/elysia'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumWeatherPlugin, WEATHER_EXT_ID, weatherOf } from '../src'

/** Stand-in identity provider: the `x-test-user` header names the account a request acts as. */
@Plugin(ForumAuth)
class FakeAuth extends ForumAuth {
	override loginAvailable(): boolean {
		return true
	}
	override authenticate(request: Request): Promise<Authentication> {
		const user = request.headers.get('x-test-user')
		return Promise.resolve(
			user === null ? { status: 'guest' } : { status: 'authenticated', userId: user },
		)
	}
	override allowsOrigin(): boolean {
		return true
	}
	override beginLogin(): never {
		throw new Error('not used')
	}
	override completeLogin(): never {
		throw new Error('not used')
	}
	override logout(): never {
		throw new Error('not used')
	}
	override logoutEverywhere(): never {
		throw new Error('not used')
	}
	override revokeUserSessions(): Promise<number> {
		return Promise.resolve(0)
	}
	override backchannelLogout(): never {
		throw new Error('not used')
	}
	override publicOrigin(): string | null {
		return 'https://forum.example'
	}
	override openSession(): never {
		throw new Error('not used')
	}
	override testLoginAvailable(): boolean {
		return false
	}
	override testLogin(): never {
		throw new Error('not used')
	}
}

const createHost = () =>
	createTestHost({
		services: [elysia(), postgres(pglite({ dataDir: 'memory://' }))],
	})

type Host = Awaited<ReturnType<typeof createHost>>

function client(host: Host, userId?: string) {
	const identity: Record<string, string> = userId === undefined ? {} : { 'x-test-user': userId }
	const send = async (request: Request) => {
		const response = await host.http.fetch(request)
		const text = await response.text()
		// Parsed JSON stays untyped here; each test states the shape it expects.
		const body = text ? JSON.parse(text) : undefined
		return { status: response.status, body }
	}
	const url = (path: string) => new URL(`/api/forum${path}`, host.http.origin)
	return {
		get: (path: string) => send(new Request(url(path), { headers: identity })),
		post: (path: string, payload: unknown) =>
			send(
				new Request(url(path), {
					method: 'POST',
					headers: { ...identity, 'content-type': 'application/json' },
					body: JSON.stringify(payload),
				}),
			),
	}
}

describe('ForumWeatherPlugin', () => {
	it('turns activity into weather', () => {
		expect(weatherOf({ last24h: 12, activeAuthors24h: 3, dailyAverage: 5 })).toBe('hot')
		expect(weatherOf({ last24h: 12, activeAuthors24h: 2, dailyAverage: 5 })).toBe('sunny')
		expect(weatherOf({ last24h: 12, activeAuthors24h: 1, dailyAverage: 5 })).toBe('cloudy')
		expect(weatherOf({ last24h: 12, activeAuthors24h: 4, dailyAverage: 8 })).toBe('sunny')
		expect(weatherOf({ last24h: 9, activeAuthors24h: 2, dailyAverage: null })).toBe('sunny')
		expect(weatherOf({ last24h: 2, activeAuthors24h: 2, dailyAverage: 0.5 })).toBe('cloudy')
		expect(weatherOf({ last24h: 0, activeAuthors24h: 0, dailyAverage: 30 })).toBe('quiet')
	})

	it('reports the weather of the categories the reader may see', async () => {
		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumWeatherPlugin.nodeAddress())
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const admin = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
		const staff = (await core.createCategory(admin, { name: 'Staff', slug: 'staff' })).unwrap()
		// Moderators and up only: guests and members are denied, moderators are explicitly allowed.
		;(
			await core.setRoleGrantsBatch(admin, [
				{
					roleId: 'guest',
					change: { node: 'category.view', categoryId: staff.id, value: false },
				},
				{
					roleId: 'member',
					change: { node: 'category.view', categoryId: staff.id, value: false },
				},
				{
					roleId: 'moderator',
					change: { node: 'category.view', categoryId: staff.id, value: true },
				},
			])
		).unwrap()
		const thread = (
			await core.createThread(admin, { categoryId: talk.id, title: 'Hi', body: 'x' })
		).unwrap()
		;(await core.createPost(admin, { threadId: thread.id, body: 'y' })).unwrap()

		const report = await client(host).get(`/ext/${WEATHER_EXT_ID}/all`)
		expect(report.status).toBe(200)
		const byId = new Map(
			report.body.items.map((item: { categoryId: string }) => [item.categoryId, item]),
		)
		expect(byId.get(talk.id)).toEqual({
			categoryId: talk.id,
			level: 'cloudy',
			last24h: 2,
			dailyAverage: null,
		})
		expect(byId.has(staff.id)).toBe(false)
		const stream = (await core.listCategories(admin)).find((category) => category.kind === 'stream')
		expect(stream).toBeDefined()
		expect(byId.has(stream!.id)).toBe(false)

		const meta = await client(host).get('/meta')
		expect(meta.status).toBe(200)
		expect(
			meta.body.uiSlots.filter((entry: { extId?: unknown }) => entry.extId === WEATHER_EXT_ID),
		).toEqual([
			{ extId: WEATHER_EXT_ID, slot: 'category.header' },
			{ extId: WEATHER_EXT_ID, slot: 'home.sidebar' },
			{ extId: WEATHER_EXT_ID, slot: 'category.badges' },
		])
	})
})

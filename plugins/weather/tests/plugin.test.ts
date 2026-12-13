import type { Authentication, ForumAuth } from '@pluxum/auth'
import { ForumApiPlugin } from '@pluxum/api'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createTestRuntime } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it, onTestFinished } from 'vitest'
import { ForumWeatherPlugin, WEATHER_EXT_ID, weatherOf } from '../src'

/** Stand-in identity provider: every request is a guest. */
class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const fake = {
			authenticate: (): Promise<Authentication> => Promise.resolve({ status: 'guest' }),
			allowsOrigin: () => true,
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what these routes call
		return fake as unknown as ForumAuth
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

	it('reports only the categories the reader may see', async () => {
		const harness = await createTestRuntime()
		onTestFinished(() => harness.close())
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumWeatherPlugin)
		await harness.runtime.startAll()
		const forum = harness.runtime.getService('forum')!

		const adminUser = (
			await forum.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await forum.grantRole(adminUser.id, 'admin')).unwrap()
		const admin = await forum.principalOf(adminUser.id)
		const talk = (await forum.createCategory(admin, { name: 'Talk', slug: 'talk' })).unwrap()
		const staff = (await forum.createCategory(admin, { name: 'Staff', slug: 'staff' })).unwrap()
		;(
			await forum.setRoleGrantsBatch(admin, [
				{ roleId: 'guest', change: { node: 'category.view', categoryId: staff.id, value: false } },
				{ roleId: 'member', change: { node: 'category.view', categoryId: staff.id, value: false } },
			])
		).unwrap()

		const response = await harness.request(`/api/forum/ext/${WEATHER_EXT_ID}/all`)
		expect(response.status).toBe(200)
		const report: { items: Array<{ categoryId: string }> } = await response.json()
		const ids = report.items.map((item) => item.categoryId)
		expect(ids).toContain(talk.id)
		expect(ids).not.toContain(staff.id)
	})
})

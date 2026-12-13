import { CORE_MIGRATIONS_DIR, ForumCachePlugin, ForumCorePlugin } from '@pluxum/core'
import { GUEST } from '@pluxum/domain'
import { createTestRuntime } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'

/** Counts how often the core asks for a body to be rendered. */
const renders: string[] = []

class CountingRendererPlugin extends definePlugin({
	id: 'counting-renderer',
	inject: ['forum'],
}) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerContentRenderer({
				id: 'test.counting',
				format: 'markdown',
				render: (source) => {
					renders.push(source)
					return `<p>${source}</p>`
				},
			}),
		)
	}
}

async function boot() {
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(CountingRendererPlugin)
	harness.register(ForumCachePlugin)
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!(core instanceof ForumCorePlugin)) throw new Error('ForumCorePlugin service is not active')
	const adminUser = (
		await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
	).unwrap()
	;(await core.grantRole(adminUser.id, 'admin')).unwrap()
	const admin = await core.principalOf(adminUser.id)
	const category = (await core.createCategory(admin, { name: 'General', description: '' })).unwrap()
	return { harness, core, admin, category, [Symbol.asyncDispose]: () => harness.close() }
}

describe('forum cache plugin', () => {
	it('renders a post body once and serves the same HTML afterwards', async () => {
		await using env = await boot()
		const { core, admin, category } = env
		expect(core.cacheId()).toBe('forum-cache.cache')
		const thread = (
			await core.createThread(admin, { categoryId: category.id, title: '缓存', body: '只渲染一次' })
		).unwrap()
		renders.length = 0
		const first = (await core.getThread(GUEST, thread.ref)).unwrap()
		const second = (await core.getThread(GUEST, thread.ref)).unwrap()
		expect(first.posts.items[0]?.bodyHtml).toBe('<p>只渲染一次</p>')
		expect(second.posts.items[0]?.bodyHtml).toBe('<p>只渲染一次</p>')
		expect(renders.filter((source) => source === '只渲染一次')).toHaveLength(1)

		// An edited body is new source: rendered again.
		const opening = first.posts.items[0]
		if (!opening) throw new Error('no opening post')
		;(await core.updatePost(admin, opening.id, { body: '改过了' })).unwrap()
		const edited = (await core.getThread(GUEST, thread.ref)).unwrap()
		expect(edited.posts.items[0]?.bodyHtml).toBe('<p>改过了</p>')
	})

	it('keeps listings until a write changes them', async () => {
		await using env = await boot()
		const { harness, core, admin, category } = env
		const post = (title: string) =>
			core.createThread(admin, { categoryId: category.id, title, body: '正文' })
		;(await post('第一个')).unwrap()

		const feed = await core.listRecentThreads(GUEST)
		expect(feed.items.map((item) => item.title)).toEqual(['第一个'])
		const listing = (await core.listThreads(GUEST, category.slug)).unwrap()
		expect(listing.threads.total).toBe(1)
		expect((await core.communityPulse(GUEST)).members).toBe(1)

		// Each kind of write shows up on the next read.
		;(await post('第二个')).unwrap()
		expect((await core.listRecentThreads(GUEST)).items.map((item) => item.title)).toEqual([
			'第二个',
			'第一个',
		])
		expect((await core.listThreads(GUEST, category.slug)).unwrap().threads.total).toBe(2)
		await core.ensureUser({ subject: 'test:new', displayName: 'Newcomer' })
		expect((await core.communityPulse(GUEST)).members).toBe(2)
		;(await core.updateCategory(admin, category.id, { name: '综合' })).unwrap()
		expect((await core.listThreads(GUEST, category.slug)).unwrap().category.name).toBe('综合')
		expect((await core.listThreads(GUEST, 'missing')).isErr()).toBe(true)

		// Without the plugin the core reads fresh, and keeps working.
		await harness.runtime.stop('cache')
		expect(core.cacheId()).toBeNull()
		;(await post('第三个')).unwrap()
		expect((await core.listRecentThreads(GUEST)).total).toBe(3)
	})
})

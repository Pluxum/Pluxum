import { ForumCorePlugin } from '@pluxum/core'
import { ForumMarkdownPlugin } from '@pluxum/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'

const createHost = () => createTestHost({ services: [postgres(pglite({ dataDir: 'memory://' }))] })

/** A thread whose opening post has the given source; returns a reader of that post. */
async function openingPost(core: ForumCorePlugin, body: string) {
	const user = (await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })).unwrap()
	;(await core.grantRole(user.id, 'admin')).unwrap()
	const admin = await core.principalOf(user.id)
	const category = (await core.createCategory(admin, { name: 'General' })).unwrap()
	const thread = (
		await core.createThread(admin, { categoryId: category.id, title: 'Markdown', body })
	).unwrap()
	return async (from: ForumCorePlugin = core) =>
		(await from.getThread(admin, thread.id)).unwrap().posts.items[0]
}

describe('ForumMarkdownPlugin', () => {
	it('has its links filtered by the core', async () => {
		await using host = await createHost()
		const core = (
			await host.start([ForumCorePlugin.nodeAddress(), ForumMarkdownPlugin.nodeAddress()])
		)[0]
		const read = await openingPost(
			core,
			'[坏](javascript:alert(1)) [外](https://example.com/?a=1&b=2) [内](/c/general)',
		)

		expect((await read()).bodyHtml).toBe(
			'<p><a>坏</a> <a href="https://example.com/?a=1&amp;b=2" rel="nofollow ugc noopener">外</a> <a href="/c/general">内</a></p>\n',
		)
	})
})

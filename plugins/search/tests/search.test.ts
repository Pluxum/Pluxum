import {
	ForumApiPlugin,
	type Authentication,
	type ForumAuth,
	CORE_MIGRATIONS_DIR,
	ForumCorePlugin,
} from '@pluxum/core'
import type { MetaDto, SearchPageDto } from '@pluxum/domain'
import {
	createForumTestClient as client,
	createTestRuntime,
	type TestRuntimeHarness,
} from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import {
	createSearchTokenizer,
	ForumSearchPlugin,
	SEARCH_MIGRATIONS_DIR,
	stripMarkup,
} from '../src'

class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const fake = {
			authenticate: (request: Request): Promise<Authentication> => {
				const userId = request.headers.get('x-test-user')
				return Promise.resolve(
					userId === null ? { status: 'guest' } : { status: 'authenticated', userId },
				)
			},
			allowsOrigin: (request: Request) => !request.headers.has('origin'),
			loginAvailable: () => false,
			passwordLoginAvailable: () => false,
			providerLabel: () => null,
			providerLabelI18n: () => undefined,
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what these routes call
		return fake as unknown as ForumAuth
	}
}

async function setUp(harness: TestRuntimeHarness, customWords: string[] = []) {
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumSearchPlugin, {
		migrations: SEARCH_MIGRATIONS_DIR,
		initialConfig: customWords.length > 0 ? { customWords } : undefined,
	})
	await harness.runtime.startAll()

	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
	const adminUser = (
		await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
	).unwrap()
	;(await core.grantRole(adminUser.id, 'admin')).unwrap()
	const admin = await core.principalOf(adminUser.id)
	const aliceUser = (
		await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })
	).unwrap()
	const bobUser = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
	const alice = await core.principalOf(aliceUser.id)
	const bob = await core.principalOf(bobUser.id)
	const general = (await core.createCategory(admin, { name: '综合讨论', slug: 'general' })).unwrap()
	const dev = (await core.createCategory(admin, { name: '技术开发', slug: 'dev' })).unwrap()
	return { core, admin, aliceUser, bobUser, alice, bob, general, dev }
}

describe('tokenize & snippet helpers', () => {
	it('strips Markdown and HTML tags while preserving code identifiers', () => {
		const raw = [
			'## PostgreSQL 检索指南',
			'',
			'这里介绍 **中文分词**、*全文检索* 与 ~~旧方案~~，详见 [官方文档](https://example.com/docs)。',
			'![架构图](/api/forum/ext/forum-attachments/files/11111111-1111-4111-8111-111111111111)',
			'<div class="note">原生 <b>HTML</b> 标签<script>alert(1)</script></div>',
			'行内类型 `Result<SearchPageDto, ForumError>` 与字段 `ts_rank_cd`',
		].join('\n')

		const plain = stripMarkup(raw)
		expect(plain).toContain('PostgreSQL 检索指南')
		expect(plain).toContain('中文分词')
		expect(plain).toContain('官方文档')
		expect(plain).toContain('架构图')
		expect(plain).toContain('原生 HTML 标签')
		expect(plain).toContain('Result<SearchPageDto, ForumError>')
		expect(plain).toContain('ts_rank_cd')
		expect(plain).not.toContain('https://example.com/docs')
		expect(plain).not.toContain('11111111-1111-4111-8111-111111111111')
		expect(plain).not.toContain('alert(1)')
		expect(plain).not.toContain('<div')
	})

	it('uses search-mode segmentation for index recall and precise-mode for queries', () => {
		const tokenizer = createSearchTokenizer()
		const indexTokens = tokenizer.tokenizeForIndex('我买了一副乒乓球拍！PostgreSQL 17')
		expect(indexTokens.split(' ')).toEqual(
			expect.arrayContaining(['乒乓', '球拍', '乒乓球', '乒乓球拍', 'postgresql', '17']),
		)
		expect(tokenizer.tokenizeForQuery('乒乓球拍 PostgreSQL?!')).toEqual(['乒乓球拍', 'postgresql'])
		expect(tokenizer.tokenizeForQuery('   ？？？……   ')).toEqual([])

		const customTokenizer = createSearchTokenizer(['派鲁克塞尔'])
		expect(customTokenizer.tokenizeForQuery('欢迎来到派鲁克塞尔论坛')).toContain('派鲁克塞尔')

		const dictTokenizer = createSearchTokenizer(['云原生架构'])
		expect(dictTokenizer.tokenizeForQuery('采用云原生架构部署')).toContain('云原生架构')
	})

	it('strips pathological markup inputs in linear time', () => {
		const cases = [`a${'\n'.repeat(20_000)}b`, `---${' '.repeat(20_000)}x`, '['.repeat(20_000)]
		for (const input of cases) {
			const started = performance.now()
			stripMarkup(input)
			const elapsed = performance.now() - started
			// Generous threshold to avoid CI flakiness while catching quadratic regressions.
			expect(elapsed).toBeLessThan(500)
		}
	})
})

describe('ForumSearchPlugin', () => {
	it('indexes Chinese & English posts, ranks title weight A above body weight B, and filters queries', async () => {
		await using harness = await createTestRuntime()
		const { core, alice, bob, aliceUser, bobUser, general, dev } = await setUp(harness)

		// Thread 1: term in body only (weight B)
		const bodyHitThread = (
			await core.createThread(alice, {
				categoryId: general.id,
				title: '周末运动装备推荐',
				body: '昨天新买了一副专业**乒乓球拍**，手感非常扎实，适合进阶练习。',
			})
		).unwrap()

		// Thread 2: term in title (weight A)
		const titleHitThread = (
			await core.createThread(bob, {
				categoryId: dev.id,
				title: '乒乓球拍底板材质对比分析',
				body: '本文对比纯木底板与碳纤维底板的弹性差异。',
			})
		).unwrap()

		// Reply on Thread 2 by Alice containing Markdown + raw HTML lookalikes
		const reply = (
			await core.createPost(alice, {
				threadId: titleHitThread.id,
				body: '补充测试数据：`PostgreSQL` 全文索引延迟 < 5ms，避免 <img src=x onerror=alert(1)> 注入。',
			})
		).unwrap()

		// Sub-word recall from `cutForSearch`: "乒乓", "球拍", "乒乓球", "乒乓球拍" all find both threads
		await Promise.all(
			['乒乓', '球拍', '乒乓球', '乒乓球拍'].map(async (term) => {
				const res = await client(harness).get(`/search?q=${encodeURIComponent(term)}`)
				expect(res.status).toBe(200)
				const page: SearchPageDto = res.body
				expect(page.total).toBe(2)
				// Title match (weight A) ranks ahead of body-only match (weight B)
				expect(page.items[0]?.threadId).toBe(titleHitThread.id)
				expect(page.items[1]?.threadId).toBe(bodyHitThread.id)
			}),
		)

		// Snippet highlights <mark> safely and strips raw HTML tags
		const pgRes = await client(harness).get('/search?q=PostgreSQL')
		expect(pgRes.status).toBe(200)
		const pgPage: SearchPageDto = pgRes.body
		expect(pgPage.total).toBe(1)
		expect(pgPage.items[0]).toMatchObject({
			postId: reply.id,
			threadId: titleHitThread.id,
			categoryId: dev.id,
			opening: false,
			title: '乒乓球拍底板材质对比分析',
			author: { id: aliceUser.id, displayName: 'Alice' },
		})
		expect(pgPage.items[0]?.snippetHtml).toContain('<mark>PostgreSQL</mark>')
		expect(pgPage.items[0]?.snippetHtml).not.toContain('<img')
		expect(pgPage.items[0]?.snippetHtml).not.toContain('onerror')

		// Filter: threadsOnly excludes replies
		const threadsOnlyRes = await client(harness).get('/search?q=PostgreSQL&threadsOnly=true')
		expect(threadsOnlyRes.body.total).toBe(0)

		// Filter: categoryId narrows to one category
		const catRes = await client(harness).get(
			`/search?q=${encodeURIComponent('乒乓球拍')}&categoryId=${general.id}`,
		)
		expect(catRes.body.total).toBe(1)
		expect(catRes.body.items[0]?.threadId).toBe(bodyHitThread.id)

		// Filter: authorId narrows to Bob's posts
		const authorRes = await client(harness).get(
			`/search?q=${encodeURIComponent('乒乓球拍')}&authorId=${bobUser.id}`,
		)
		expect(authorRes.body.total).toBe(1)
		expect(authorRes.body.items[0]?.threadId).toBe(titleHitThread.id)

		// Pagination
		const page1 = await client(harness).get(
			`/search?q=${encodeURIComponent('乒乓球拍')}&page=1&pageSize=1`,
		)
		const page2 = await client(harness).get(
			`/search?q=${encodeURIComponent('乒乓球拍')}&page=2&pageSize=1`,
		)
		expect(page1.body.total).toBe(2)
		expect(page1.body.items).toHaveLength(1)
		expect(page2.body.items).toHaveLength(1)
		expect(page1.body.items[0]?.postId).not.toBe(page2.body.items[0]?.postId)
	})

	it('keeps the index synchronized across create, edit, thread rename, and soft delete hooks', async () => {
		await using harness = await createTestRuntime()
		const { core, alice, bob, general } = await setUp(harness)

		const thread = (
			await core.createThread(alice, {
				categoryId: general.id,
				title: '初代标题量子芯片',
				body: '主楼初始内容讨论超导电路。',
			})
		).unwrap()

		const reply = (
			await core.createPost(bob, {
				threadId: thread.id,
				body: '一楼回复讨论低温制冷机。',
			})
		).unwrap()

		expect((await core.search(alice, { query: '量子芯片' })).unwrap().total).toBe(1)
		expect((await core.search(alice, { query: '低温制冷机' })).unwrap().total).toBe(1)

		// A rebuild on request answers with the posts indexed and leaves the results the same.
		expect(await harness.runtime.getService('search')?.reindex()).toBe(2)
		expect((await core.search(alice, { query: '量子芯片' })).unwrap().total).toBe(1)

		// Rename thread -> old title disappears, new title matches, and reply hit gets the new title
		;(await core.updateThread(alice, thread.id, { title: '新版标题光子计算' })).unwrap()
		expect((await core.search(alice, { query: '量子芯片' })).unwrap().total).toBe(0)
		expect((await core.search(alice, { query: '光子计算' })).unwrap().total).toBe(1)
		const replyAfterRename = (await core.search(alice, { query: '低温制冷机' })).unwrap()
		expect(replyAfterRename.items[0]?.title).toBe('新版标题光子计算')

		// Edit reply -> old reply body disappears, new reply body matches
		;(await core.updatePost(bob, reply.id, { body: '一楼修改为讨论激光干涉仪。' })).unwrap()
		expect((await core.search(alice, { query: '低温制冷机' })).unwrap().total).toBe(0)
		expect((await core.search(alice, { query: '激光干涉仪' })).unwrap().total).toBe(1)

		// Soft-delete reply -> removed from index while opening post remains
		;(await core.deletePost(bob, reply.id)).unwrap()
		expect((await core.search(alice, { query: '激光干涉仪' })).unwrap().total).toBe(0)
		expect((await core.search(alice, { query: '超导电路' })).unwrap().total).toBe(1)

		// Soft-delete thread -> opening post (and any remaining replies) removed from index
		await core.createPost(bob, { threadId: thread.id, body: '二楼补充拓扑量子比特。' })
		expect((await core.search(alice, { query: '拓扑量子比特' })).unwrap().total).toBe(1)
		;(await core.deleteThread(alice, thread.id)).unwrap()
		expect((await core.search(alice, { query: '超导电路' })).unwrap().total).toBe(0)
		expect((await core.search(alice, { query: '光子计算' })).unwrap().total).toBe(0)
		expect((await core.search(alice, { query: '拓扑量子比特' })).unwrap().total).toBe(0)
	})

	it('enforces category view permissions on search results and explicit category filters', async () => {
		await using harness = await createTestRuntime()
		const { core, admin, alice, bob, general } = await setUp(harness)
		const staffOnly = (
			await core.createCategory(admin, { name: '内部版务', slug: 'staff-only' })
		).unwrap()

		const disposePolicy = core.registerPermissionPolicy({
			id: 'test.staff-category',
			evaluate: ({ principal, action, resource }) => {
				if (
					(action === 'category.view' || action === 'thread.view') &&
					resource.categoryId === staffOnly.id &&
					!principal.roles.includes('admin')
				) {
					return 'deny'
				}
				return 'abstain'
			},
		})

		await core.createThread(alice, {
			categoryId: general.id,
			title: '公开安全公告',
			body: '零信任网络升级通知。',
		})
		await core.createThread(admin, {
			categoryId: staffOnly.id,
			title: '内部安全审计',
			body: '零信任网关密钥轮换记录。',
		})

		// Bob (member) sees only the public hit; explicit staffOnly filter answers 404
		const bobSearch = await client(harness, bob.userId ?? undefined).get(
			`/search?q=${encodeURIComponent('零信任')}`,
		)
		expect(bobSearch.status).toBe(200)
		expect(bobSearch.body.total).toBe(1)
		expect(bobSearch.body.items[0]?.categoryId).toBe(general.id)

		const bobForbiddenCat = await client(harness, bob.userId ?? undefined).get(
			`/search?q=${encodeURIComponent('零信任')}&categoryId=${staffOnly.id}`,
		)
		expect(bobForbiddenCat.status).toBe(404)

		// Admin sees both hits
		const adminSearch = await client(harness, admin.userId ?? undefined).get(
			`/search?q=${encodeURIComponent('零信任')}`,
		)
		expect(adminSearch.status).toBe(200)
		expect(adminSearch.body.total).toBe(2)

		disposePolicy()
	})

	it('backfills pre-existing posts on mid-flight startup and reconciles changes across stop/restart', async () => {
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const admin = await core.principalOf(adminUser.id)
		const aliceUser = (
			await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })
		).unwrap()
		const alice = await core.principalOf(aliceUser.id)
		const general = (
			await core.createCategory(admin, { name: '历史存档', slug: 'archive' })
		).unwrap()

		// Before ForumSearchPlugin is registered: meta reports search unavailable & /search answers 503
		const metaBefore: MetaDto = (await client(harness).get('/meta')).body
		expect(metaBefore.search.available).toBe(false)
		expect((await client(harness).get('/search?q=历史')).status).toBe(503)

		// Pre-existing visible thread + reply, plus a deleted reply that must NOT be indexed
		const existingThread = (
			await core.createThread(alice, {
				categoryId: general.id,
				title: '历史遗留分布式事务讨论',
				body: '两阶段提交与幂等补偿机制。',
			})
		).unwrap()
		const keptReply = (
			await core.createPost(alice, {
				threadId: existingThread.id,
				body: '回填保留回复：共识算法 Raft 日志复制。',
			})
		).unwrap()
		const deletedBeforeStart = (
			await core.createPost(alice, {
				threadId: existingThread.id,
				body: '已删回复：拜占庭容错旧草稿。',
			})
		).unwrap()
		;(await core.deletePost(alice, deletedBeforeStart.id)).unwrap()

		// Enable ForumSearchPlugin mid-flight -> registers immediately, backfills in background
		harness.register(ForumSearchPlugin, { migrations: SEARCH_MIGRATIONS_DIR })
		await harness.runtime.start('search')

		const metaRunning: MetaDto = (await client(harness).get('/meta')).body
		expect(metaRunning.search.available).toBe(true)
		expect(core.searchAvailable()).toBe(true)

		// Join the background backfill so assertions see the finished index.
		await harness.runtime.getService('search')?.reindex()

		expect((await core.search(alice, { query: '分布式事务' })).unwrap().total).toBe(1)
		expect((await core.search(alice, { query: 'Raft' })).unwrap().total).toBe(1)
		expect((await core.search(alice, { query: '拜占庭容错' })).unwrap().total).toBe(0)

		// Stop ForumSearchPlugin -> withdraws provider and hooks cleanly
		await harness.runtime.stop('search')
		expect(core.searchAvailable()).toBe(false)
		expect((await client(harness).get('/meta')).body.search.available).toBe(false)
		expect((await client(harness).get('/search?q=Raft')).status).toBe(503)

		// Mutate posts while ForumSearchPlugin is offline: delete keptReply, add offlineReply
		;(await core.deletePost(alice, keptReply.id)).unwrap()
		await core.createPost(alice, {
			threadId: existingThread.id,
			body: '停机期间新增：向量时钟冲突检测。',
		})

		// Restart ForumSearchPlugin -> reconciles both offline deletion and offline creation
		await harness.runtime.start('search')
		await harness.runtime.getService('search')?.reindex()
		expect((await core.search(alice, { query: 'Raft' })).unwrap().total).toBe(0)
		expect((await core.search(alice, { query: '向量时钟' })).unwrap().total).toBe(1)

		// Reload ForumCorePlugin -> dependent ForumSearchPlugin re-registers automatically
		await harness.runtime.reload('core')
		const restartedCore = harness.runtime.getService('forum')
		if (!restartedCore) throw new Error('the forum service is not active')
		expect(harness.runtime.getState('search')?.status).toBe('running')
		expect(restartedCore.searchAvailable()).toBe(true)
		await harness.runtime.getService('search')?.reindex()
		expect((await restartedCore.search(alice, { query: '向量时钟' })).unwrap().total).toBe(1)
	})

	it('excludes anonymous threads from the index and hides spoilers in snippets', async () => {
		await using harness = await createTestRuntime()
		const { core, alice, aliceUser, general } = await setUp(harness)

		// Spoiler thread: inline and block spoilers must not appear in snippetHtml
		await core.createThread(alice, {
			categoryId: general.id,
			title: '剧透测试电影结局讨论',
			body: '公开前缀 ||凶手是管家|| 中间文字\n:::剧透 结局\n主角其实早已醒来\n:::\n公开后缀',
		})

		const spoilerSearch = (await core.search(alice, { query: '电影结局' })).unwrap()
		expect(spoilerSearch.total).toBe(1)
		const snippet = spoilerSearch.items[0]?.snippetHtml ?? ''
		expect(snippet).toContain('公开前缀')
		expect(snippet).toContain('公开后缀')
		expect(snippet).not.toContain('凶手是管家')
		expect(snippet).not.toContain('主角其实早已醒来')

		// Anonymous thread: never indexed even when searching with authorId filter
		const disposeAnon = core.registerAnonymityPolicy({
			allowsOptIn: () => true,
			category: () => false,
		})
		try {
			const anonThread = (
				await core.createThread(alice, {
					categoryId: general.id,
					title: '匿名树洞秘密代号琥珀',
					body: '这是一条匿名正文包含唯一词翡翠。',
					anonymous: true,
				})
			).unwrap()
			await core.createPost(alice, {
				threadId: anonThread.id,
				body: '匿名回复包含唯一词蓝宝石。',
			})

			expect((await core.search(alice, { query: '琥珀' })).unwrap().total).toBe(0)
			expect(
				(await core.search(alice, { query: '翡翠', authorId: aliceUser.id })).unwrap().total,
			).toBe(0)
			expect(
				(await core.search(alice, { query: '蓝宝石', authorId: aliceUser.id })).unwrap().total,
			).toBe(0)

			// Reindex skips unchanged visible documents and keeps anonymous ones excluded
			expect(await harness.runtime.getService('search')?.reindex()).toBe(1)
			expect((await core.search(alice, { query: '翡翠' })).unwrap().total).toBe(0)
		} finally {
			disposeAnon()
		}
	})
})

import { createHmac } from 'node:crypto'
import {
	ForumApiPlugin,
	type Authentication,
	type ForumAuth,
	type RequestAuthenticator,
	CORE_MIGRATIONS_DIR,
	ForumCorePlugin,
} from '@pluxum/core'
import { ForumPostsPlugin, POSTS_MIGRATIONS_DIR } from '@pluxum/posts'
import { PgSecretStore } from '@pluxum/runtime'
import { createTestRuntime } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentsTables, aiCache } from '../../src/agents/database.ts'
import { AGENTS_MIGRATIONS_DIR, ForumAgentsPlugin, LLM_API_KEY_SECRET } from '../../src/index.ts'

class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const authenticators = new Map<string, RequestAuthenticator>()
		const fake = {
			registerRequestAuthenticator: (authenticator: RequestAuthenticator) => {
				authenticators.set(authenticator.id, authenticator)
				return () => {
					if (authenticators.get(authenticator.id) === authenticator) {
						authenticators.delete(authenticator.id)
					}
				}
			},
			authenticate: async (request: Request): Promise<Authentication> => {
				const results = await Promise.all(
					[...authenticators.values()].map((entry) => entry.authenticate(request)),
				)
				const external = results.find((result) => result !== null)
				if (external) return external
				const user = request.headers.get('x-test-user')
				return user === null ? { status: 'guest' } : { status: 'authenticated', userId: user }
			},
			allowsOrigin: (request: Request) => !request.headers.has('origin'),
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what these routes call
		return fake as unknown as ForumAuth
	}
}

afterEach(() => {
	vi.restoreAllMocks()
})

describe('ForumAgentsPlugin', () => {
	it('supports bots, PAT lifecycle, HMAC webhooks, MCP tools, similar-thread search boost, summarize and translate', async () => {
		const webhookRequests: Array<{ url: string; headers: Record<string, string>; body: string }> =
			[]
		let llmCalls = 0

		const setupDescriptor = Object.getOwnPropertyDescriptor(ForumAgentsPlugin.prototype, 'setup')
		vi.spyOn(ForumAgentsPlugin.prototype, 'setup').mockImplementation(async function (
			this: ForumAgentsPlugin,
		) {
			this.ctx.http.fetch = async (url, init) => {
				if (url.endsWith('/chat/completions')) {
					llmCalls += 1
					const summarizing =
						typeof init?.body === 'string' && init.body.includes('You summarize forum threads')
					const content = summarizing
						? '· Asks how to migrate.\n- **One** reply helps.\n2. Still open.'
						: 'Translated post text.'
					return Response.json({ choices: [{ message: { content } }] })
				}
				const headers: Record<string, string> = {}
				if (init?.headers && typeof init.headers === 'object') {
					for (const [k, v] of Object.entries(init.headers)) {
						if (typeof v === 'string') headers[k.toLowerCase()] = v
					}
				}
				webhookRequests.push({
					url,
					headers,
					body: typeof init?.body === 'string' ? init.body : '',
				})
				return new Response('ok', { status: 200 })
			}
			if (typeof setupDescriptor?.value !== 'function') {
				throw new Error('ForumAgentsPlugin.prototype.setup is missing')
			}
			await Reflect.apply(setupDescriptor.value, this, [])
		})

		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
		harness.register(ForumAgentsPlugin, { migrations: AGENTS_MIGRATIONS_DIR })
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')

		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const alice = (
			await core.ensureUser({ subject: 'test:alice', displayName: 'Alice', handleHint: 'alice' })
		).unwrap()
		const bob = (
			await core.ensureUser({ subject: 'test:bob', displayName: 'Bob', handleHint: 'bob' })
		).unwrap()

		const adminP = await core.principalOf(adminUser.id)
		const aliceP = await core.principalOf(alice.id)
		const bobP = await core.principalOf(bob.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()

		const apiFetch = (path: string, init: RequestInit = {}) => harness.request(path, init)

		// 1. Create a Bot account -> returns bot user ext['forum-agents'] + initial Bearer token
		const botRes = await apiFetch('/api/forum/ext/forum-agents/create-bot', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({
				displayName: 'Helper Bot',
				handleHint: 'helper-bot',
				description: 'Automated helper',
				modelLabel: 'gpt-4o-mini',
			}),
		})
		expect(botRes.status).toBe(200)
		const botJson = await botRes.json()
		expect(botJson.token).toMatch(/^plx_/)
		const botToken: string = botJson.token
		const botUserId: string = botJson.bot.userId

		const botUser = (await core.getUser(botUserId)).unwrap()
		expect(botUser.ext?.['forum-agents']).toEqual({
			bot: true,
			modelLabel: 'gpt-4o-mini',
			description: 'Automated helper',
		})

		// 2. PAT creation -> REST auth -> revocation -> 401
		const patRes = await apiFetch('/api/forum/ext/forum-agents/create-token', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({ name: 'CLI Token', scopes: ['read', 'write', 'mcp'] }),
		})
		expect(patRes.status).toBe(200)
		const patJson = await patRes.json()
		const alicePat: string = patJson.token
		const alicePatId: string = patJson.item.id
		expect(alicePat).toMatch(/^plx_/)

		const restThreadRes = await apiFetch('/api/forum/threads', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				authorization: `Bearer ${alicePat}`,
			},
			body: JSON.stringify({
				categoryId: talk.id,
				title: 'Database Migration Guide',
				body: 'How should we run schema migrations safely in production?',
			}),
		})
		expect(restThreadRes.status).toBe(201)
		const restThread = await restThreadRes.json()
		expect(restThread.author.id).toBe(alice.id)

		const revokeRes = await apiFetch('/api/forum/ext/forum-agents/revoke-token', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({ id: alicePatId }),
		})
		expect(revokeRes.status).toBe(200)
		expect((await revokeRes.json()).revoked).toBe(true)

		const rejectedRestRes = await apiFetch('/api/forum/threads', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				authorization: `Bearer ${alicePat}`,
			},
			body: JSON.stringify({
				categoryId: talk.id,
				title: 'Should Fail',
				body: 'Revoked token must be rejected',
			}),
		})
		expect(rejectedRestRes.status).toBe(401)

		const restrictedRes = await apiFetch('/api/forum/ext/forum-agents/create-token', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({ name: 'Reader', scopes: ['read'] }),
		})
		expect(restrictedRes.status).toBe(200)
		const restricted = await restrictedRes.json()
		const deniedWrite = await apiFetch('/api/forum/threads', {
			method: 'POST',
			headers: { authorization: `Bearer ${restricted.token}`, 'content-type': 'application/json' },
			body: JSON.stringify({ categoryId: talk.id, title: 'Scope test', body: 'Read only' }),
		})
		expect(deniedWrite.status).toBe(403)
		const deniedMcp = await apiFetch('/api/forum/mcp', {
			method: 'POST',
			headers: { authorization: `Bearer ${restricted.token}`, 'content-type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
		})
		expect(deniedMcp.status).toBe(403)

		// 3. Outgoing webhook subscription & HMAC-SHA256 verification
		const hookRes = await apiFetch('/api/forum/ext/forum-agents/create-webhook', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({
				url: 'https://hooks.example.test/forum',
				events: ['post.created'],
			}),
		})
		expect(hookRes.status).toBe(200)
		const hookJson = await hookRes.json()
		const hookSecret: string = hookJson.secret

		// 4. MCP Streamable HTTP: initialize, notifications/initialized, tools/list, tools/call (create_reply as Bot)
		const mcpInit = await apiFetch('/api/forum/mcp', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
		})
		expect(mcpInit.status).toBe(200)
		expect((await mcpInit.json()).result.protocolVersion).toBe('2025-03-26')

		const mcpNotify = await apiFetch('/api/forum/mcp', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
		})
		expect(mcpNotify.status).toBe(202)

		const mcpTools = await apiFetch('/api/forum/mcp', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
		})
		expect(mcpTools.status).toBe(200)
		const toolNames = (await mcpTools.json()).result.tools.map(
			(tool: { name: string }) => tool.name,
		)
		expect(toolNames).toEqual([
			'list_categories',
			'search_threads',
			'get_thread',
			'create_thread',
			'create_reply',
		])

		const mcpReplyRes = await apiFetch('/api/forum/mcp', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				authorization: `Bearer ${botToken}`,
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 3,
				method: 'tools/call',
				params: {
					name: 'create_reply',
					arguments: {
						threadId: restThread.id,
						body: 'Run Drizzle SQL migrations with backups first.',
					},
				},
			}),
		})
		expect(mcpReplyRes.status).toBe(200)
		const mcpReplyJson = await mcpReplyRes.json()
		expect(mcpReplyJson.result.isError).toBe(false)
		const createdReply = JSON.parse(mcpReplyJson.result.content[0].text)
		expect(createdReply.author.id).toBe(botUserId)

		// Verify HMAC webhook delivery fired for post.created
		const postHookDelivery = webhookRequests.find(
			(req) =>
				req.url === 'https://hooks.example.test/forum' &&
				req.headers['x-pluxum-event'] === 'post.created',
		)
		expect(postHookDelivery).toBeDefined()
		const expectedSig = `sha256=${createHmac('sha256', hookSecret).update(postHookDelivery!.body).digest('hex')}`
		expect(postHookDelivery!.headers['x-pluxum-signature']).toBe(expectedSig)
		expect(JSON.parse(postHookDelivery!.body).data).toEqual({
			threadId: restThread.id,
			categoryId: talk.id,
			postId: createdReply.id,
		})
		const hidden = (
			await core.createCategory(adminP, { name: 'Restricted', slug: 'restricted' })
		).unwrap()
		;(
			await core.setRoleGrant(adminP, 'member', {
				node: 'category.view',
				categoryId: hidden.id,
				value: false,
			})
		).unwrap()
		;(
			await core.setRoleGrant(adminP, 'admin', {
				node: 'category.view',
				categoryId: hidden.id,
				value: true,
			})
		).unwrap()
		const hiddenThread = (
			await core.createThread(adminP, {
				categoryId: hidden.id,
				title: 'Internal',
				body: 'Members cannot see this',
			})
		).unwrap()
		const deliveryCount = webhookRequests.length
		;(await core.createPost(adminP, { threadId: hiddenThread.id, body: 'Internal reply' })).unwrap()
		expect(webhookRequests).toHaveLength(deliveryCount)

		// 5. Similar threads: solved thread boosted ahead of unsolved thread
		const solvedThread = (
			await core.createThread(aliceP, {
				categoryId: talk.id,
				title: 'Migration checklist for Postgres',
				body: 'Checklist for zero-downtime migration',
			})
		).unwrap()
		const answerPost = (
			await core.createPost(bobP, {
				threadId: solvedThread.id,
				body: 'Use transactional DDL and verify indexes.',
			})
		).unwrap()
		const accepted = await apiFetch('/api/forum/ext/forum-solved/accept', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({ postId: answerPost.id, on: true }),
		})
		expect(accepted.status).toBe(200)

		const similarRes = await apiFetch(
			`/api/forum/ext/forum-agents/similar?query=${encodeURIComponent('migration')}`,
		)
		expect(similarRes.status).toBe(200)
		const similarItems: Array<{ id: string; solved: boolean }> = (await similarRes.json()).items
		expect(similarItems.length).toBeGreaterThanOrEqual(2)
		expect(similarItems[0]?.id).toBe(solvedThread.id)
		expect(similarItems[0]?.solved).toBe(true)

		// 6. Summarize requires login, falls back cleanly to extractive summary without API key, then caches
		const sumAnon = await apiFetch('/api/forum/ext/forum-agents/summarize', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ threadId: restThread.id }),
		})
		expect(sumAnon.status).toBe(401)

		const sum1 = await apiFetch('/api/forum/ext/forum-agents/summarize', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({ threadId: restThread.id }),
		})
		expect(sum1.status).toBe(200)
		const sum1Json = await sum1.json()
		expect(sum1Json.source).toBe('extractive')
		expect(sum1Json.cached).toBe(false)
		expect(sum1Json.summary).toContain('Database Migration Guide')

		const sum2 = await apiFetch('/api/forum/ext/forum-agents/summarize', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({ threadId: restThread.id }),
		})
		expect((await sum2.json()).cached).toBe(true)

		// 7. Translate unavailable without LLM key; succeeds + caches once secret key is stored
		const transFail = await apiFetch('/api/forum/ext/forum-agents/translate', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({ postId: createdReply.id, targetLang: 'zh-CN' }),
		})
		expect(transFail.status).toBe(503)

		await new PgSecretStore(harness.db, harness.keyring).set(
			'agents',
			LLM_API_KEY_SECRET,
			'sk-test-secret',
		)
		const transOk1 = await apiFetch('/api/forum/ext/forum-agents/translate', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({ postId: createdReply.id, targetLang: 'zh-CN' }),
		})
		expect(transOk1.status).toBe(200)
		const transJson1 = await transOk1.json()
		expect(transJson1.translatedText).toBe('Translated post text.')
		expect(transJson1.cached).toBe(false)
		expect(llmCalls).toBe(1)

		const transOk2 = await apiFetch('/api/forum/ext/forum-agents/translate', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
			body: JSON.stringify({ postId: createdReply.id, targetLang: 'zh-CN' }),
		})
		expect(transOk2.status).toBe(200)
		expect((await transOk2.json()).cached).toBe(true)
		expect(llmCalls).toBe(1)

		// 8. An LLM summary is one point per line, also from a row cached with bullets in it
		const summarize = async () => {
			const res = await apiFetch('/api/forum/ext/forum-agents/summarize', {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-test-user': alice.id },
				body: JSON.stringify({ threadId: restThread.id }),
			})
			return res.json()
		}
		const points = 'Asks how to migrate.\nOne reply helps.\nStill open.'
		expect(await summarize()).toMatchObject({ source: 'llm', cached: false, summary: points })

		await harness.db
			.drizzle(agentsTables)
			.update(aiCache)
			.set({ resultText: '· Asks how to migrate.\n· One reply helps.\n· Still open.' })
			.where(eq(aiCache.kind, 'summary:llm'))
		expect(await summarize()).toMatchObject({ source: 'llm', cached: true, summary: points })
	})

	it('allows toggling bots, tokens, mcp, webhooks, similar threads, and AI assist independently', async () => {
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumAgentsPlugin, {
			migrations: AGENTS_MIGRATIONS_DIR,
			initialConfig: {
				enableAiAssist: true,
				enableSimilarThreads: false,
				enableBots: false,
				enableTokens: false,
				enableMcp: false,
				enableWebhooks: false,
			},
		})
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const adminP = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
		const thread = (
			await core.createThread(adminP, { categoryId: talk.id, title: 'AI only', body: 'Hello' })
		).unwrap()

		const featuresRes = await harness.request('/api/forum/ext/forum-agents/features')
		expect(featuresRes.status).toBe(200)
		expect(await featuresRes.json()).toEqual({
			aiAssist: true,
			similarThreads: false,
			bots: false,
			tokens: false,
			mcp: false,
			webhooks: false,
		})

		const agentSlots = core
			.uiSlots()
			.filter((entry) => entry.extId === 'forum-agents')
			.map((entry) => entry.slot)
		expect(agentSlots).toContain('user.header')
		expect(agentSlots).toContain('thread.sidebar')
		expect(agentSlots).toContain('post.actions')
		expect(agentSlots).not.toContain('user.profile.tabs')
		expect(agentSlots).not.toContain('composer.toolbar')

		const botRes = await harness.request('/api/forum/ext/forum-agents/create-bot', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': adminUser.id },
			body: JSON.stringify({ displayName: 'No Bot' }),
		})
		expect(botRes.status).toBe(403)

		const tokenRes = await harness.request('/api/forum/ext/forum-agents/create-token', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': adminUser.id },
			body: JSON.stringify({ name: 'No Token' }),
		})
		expect(tokenRes.status).toBe(403)

		const hookRes = await harness.request('/api/forum/ext/forum-agents/create-webhook', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': adminUser.id },
			body: JSON.stringify({ url: 'https://example.com/hook' }),
		})
		expect(hookRes.status).toBe(403)

		const similarRes = await harness.request('/api/forum/ext/forum-agents/similar?query=hello')
		expect(similarRes.status).toBe(503)

		const mcpRes = await harness.request('/api/forum/mcp', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
		})
		expect(mcpRes.status).toBe(404)

		const sumRes = await harness.request('/api/forum/ext/forum-agents/summarize', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-test-user': adminUser.id },
			body: JSON.stringify({ threadId: thread.id }),
		})
		expect(sumRes.status).toBe(200)
	})

	it('keeps MCP search_threads working when similar-thread suggestions are disabled', async () => {
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumAgentsPlugin, {
			migrations: AGENTS_MIGRATIONS_DIR,
			initialConfig: {
				enableSimilarThreads: false,
				enableMcp: true,
			},
		})
		await harness.runtime.startAll()

		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		const adminUser = (
			await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
		).unwrap()
		;(await core.grantRole(adminUser.id, 'admin')).unwrap()
		const adminP = await core.principalOf(adminUser.id)
		const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
		const thread = (
			await core.createThread(adminP, {
				categoryId: talk.id,
				title: 'MCP Search Independence',
				body: 'Searching threads through MCP should not depend on composer suggestions.',
			})
		).unwrap()

		const similarRes = await harness.request(
			'/api/forum/ext/forum-agents/similar?query=Independence',
		)
		expect(similarRes.status).toBe(503)

		const mcpSearchRes = await harness.request('/api/forum/mcp', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 4,
				method: 'tools/call',
				params: {
					name: 'search_threads',
					arguments: { query: 'Independence', limit: 5 },
				},
			}),
		})
		expect(mcpSearchRes.status).toBe(200)
		const mcpSearchJson = await mcpSearchRes.json()
		expect(mcpSearchJson.result.isError).toBe(false)
		const items: Array<{ id: string }> = JSON.parse(mcpSearchJson.result.content[0].text).items
		expect(items.some((item) => item.id === thread.id)).toBe(true)
	})

	it('keeps bots from making bots, and ends them with their owner', async () => {
		await using harness = await createTestRuntime()
		harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		harness.register(FakeAuth)
		harness.register(ForumApiPlugin)
		harness.register(ForumAgentsPlugin, { migrations: AGENTS_MIGRATIONS_DIR })
		await harness.runtime.startAll()
		const core = harness.runtime.getService('forum')
		if (!core) throw new Error('the forum service is not active')
		const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
		const boss = (await core.ensureUser({ subject: 'test:boss', displayName: 'Boss' })).unwrap()
		;(await core.grantRole(boss.id, 'admin')).unwrap()
		const talk = (
			await core.createCategory(await core.principalOf(boss.id), { name: 'Talk' })
		).unwrap()
		const post = (action: string, headers: Record<string, string>, body: unknown) =>
			harness.request(`/api/forum/ext/forum-agents/${action}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify(body),
			})
		const asAlice = { 'x-test-user': alice.id }
		const created = await post('create-bot', asAlice, { displayName: 'Bot', handleHint: 'bot' })
		expect(created.status).toBe(200)
		const { token, bot } = await created.json()
		const asBot = { authorization: `Bearer ${token}` }
		const nested = await post('create-bot', asBot, { displayName: 'Bot 2', handleHint: 'bot-2' })
		expect(nested.status).toBe(403)

		const write = () =>
			harness.request('/api/forum/threads', {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...asBot },
				body: JSON.stringify({ categoryId: talk.id, title: 'By the bot', body: 'Hello' }),
			})
		expect((await write()).status).toBe(201)
		;(await core.removeUser(alice.id)).unwrap()
		expect((await write()).status).toBe(401)
		// What the bot wrote still says who it is.
		expect((await core.getUser(bot.userId)).unwrap().ext?.['forum-agents']).toMatchObject({
			bot: true,
		})
	})
})

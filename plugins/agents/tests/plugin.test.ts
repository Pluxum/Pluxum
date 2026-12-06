import { createHmac } from 'node:crypto'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumAuth, type Authentication } from '@pluxum/auth'
import { ForumCorePlugin } from '@pluxum/core'
import { ForumPostsPlugin } from '@pluxum/posts'
import { Plugin } from '@pluxel/core'
import { elysia } from '@pluxel/services/elysia'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { ForumAgentsPlugin, LLM_API_KEY_SECRET } from '../src'

@Plugin(ForumAuth)
class FakeAuth extends ForumAuth {
	override loginAvailable(): boolean {
		return true
	}
	override async authenticate(request: Request): Promise<Authentication> {
		const ext = await this.authenticateExternal(request)
		if (ext !== null) return ext
		const user = request.headers.get('x-test-user')
		return user === null ? { status: 'guest' } : { status: 'authenticated', userId: user }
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

describe('ForumAgentsPlugin', () => {
	it('supports bots, PAT lifecycle, HMAC webhooks, MCP tools, similar-thread search boost, summarize and translate', async () => {
		const webhookRequests: Array<{ url: string; headers: Record<string, string>; body: string }> =
			[]
		let llmCalls = 0

		await using host = await createHost()
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(FakeAuth.nodeAddress())
			change.start(ForumApiPlugin.nodeAddress())
			change.start(ForumPostsPlugin.nodeAddress())
			change.start(ForumAgentsPlugin.nodeAddress())
		})

		const core = host.require(ForumCorePlugin.nodeAddress())
		const agents = host.require(ForumAgentsPlugin.nodeAddress())

		agents.setFetchForTest(async (input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
			if (url.endsWith('/chat/completions')) {
				llmCalls += 1
				return Response.json({
					choices: [{ message: { content: 'Translated post text.' } }],
				})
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
		})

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

		const apiFetch = (path: string, init: RequestInit = {}) =>
			host.http.fetch(new Request(new URL(path, host.http.origin), init))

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

		const restricted = (
			await agents.createToken(aliceP, { name: 'Reader', scopes: ['read'] })
		).unwrap()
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

		// 6. Summarize falls back cleanly to extractive summary without API key, then caches
		const sum1 = await apiFetch('/api/forum/ext/forum-agents/summarize', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ threadId: restThread.id }),
		})
		expect(sum1.status).toBe(200)
		const sum1Json = await sum1.json()
		expect(sum1Json.source).toBe('extractive')
		expect(sum1Json.cached).toBe(false)
		expect(sum1Json.summary).toContain('Database Migration Guide')

		const sum2 = await apiFetch('/api/forum/ext/forum-agents/summarize', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ threadId: restThread.id }),
		})
		expect((await sum2.json()).cached).toBe(true)

		// 7. Translate unavailable without LLM key; succeeds + caches once Vault key is stored
		const transFail = await apiFetch('/api/forum/ext/forum-agents/translate', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ postId: createdReply.id, targetLang: 'zh-CN' }),
		})
		expect(transFail.status).toBe(503)

		await agents.ctx.vault.kv().set(LLM_API_KEY_SECRET, 'sk-test-secret')
		const transOk1 = await apiFetch('/api/forum/ext/forum-agents/translate', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ postId: createdReply.id, targetLang: 'zh-CN' }),
		})
		expect(transOk1.status).toBe(200)
		const transJson1 = await transOk1.json()
		expect(transJson1.translatedText).toBe('Translated post text.')
		expect(transJson1.cached).toBe(false)
		expect(llmCalls).toBe(1)

		const transOk2 = await apiFetch('/api/forum/ext/forum-agents/translate', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ postId: createdReply.id, targetLang: 'zh-CN' }),
		})
		expect(transOk2.status).toBe(200)
		expect((await transOk2.json()).cached).toBe(true)
		expect(llmCalls).toBe(1)
	})
})

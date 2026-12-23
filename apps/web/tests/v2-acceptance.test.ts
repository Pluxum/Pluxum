// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import {
	ForumApiPlugin,
	ACCOUNTS_MIGRATIONS_DIR,
	ForumAccountsPlugin,
	ForumAuthPlugin,
	CORE_MIGRATIONS_DIR,
	ForumCachePlugin,
	ForumCorePlugin,
	ForumMarkdownPlugin,
} from '@pluxum/core'
import {
	ATTACHMENTS_EXT_ID,
	ATTACHMENTS_MIGRATIONS_DIR,
	ForumAttachmentsPlugin,
} from '@pluxum/media'
import {
	ForumModerationPlugin,
	ForumRatesPlugin,
	MODERATION_MIGRATIONS_DIR,
} from '@pluxum/moderation'
import { ForumNotificationsPlugin, NOTIFICATIONS_MIGRATIONS_DIR } from '@pluxum/notifications'
import {
	ForumPostsPlugin,
	ForumTagsPlugin,
	POSTS_MIGRATIONS_DIR,
	TAGS_MIGRATIONS_DIR,
} from '@pluxum/posts'
import {
	createPgliteRuntimeDatabase,
	type RedisManagerLike,
	type RuntimeDatabase,
} from '@pluxum/runtime'
import { PLUGIN_EPOCH_HEADER } from '@pluxum/runtime/http'
import { createTestRuntime } from '@pluxum/runtime/testing'
import { ForumSearchPlugin, SEARCH_MIGRATIONS_DIR } from '@pluxum/search'
import { RouterContextProvider } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { setInProcessApiFetch } from '../app/lib/forum-api.server'
import { action as loginRouteAction } from '../app/routes/login'
import { loader as searchRouteLoader } from '../app/routes/search'
import { loader as threadRouteLoader } from '../app/routes/thread'
import { action as threadNewRouteAction } from '../app/routes/thread-new'

const ORIGIN = 'http://127.0.0.1:3199'

// 1x1 transparent PNG (synthetic fixture)
const TINY_PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
	'base64',
)

const tempDirs: string[] = []

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/**
 * Pure in-memory implementation of the Redis Lua scripts used by the `@pluxum/core` auth `SessionStore`.
 * Keeps Vitest integration runs isolated from any local or production Redis/Valkey instance.
 */
function createMemorySessionRedis(): RedisManagerLike {
	interface SessionRecord {
		userId: string
		sidHash: string
		expiresAt: number
	}
	const sessions = new Map<string, SessionRecord>()
	const userSessions = new Map<string, Set<string>>()
	const sidSessions = new Map<string, Set<string>>()
	const loginStates = new Map<string, { value: string; expiresAt: number }>()

	const revokeByHash = (hash: string): number => {
		const existing = sessions.get(hash)
		if (!existing) return 0
		sessions.delete(hash)
		userSessions.get(existing.userId)?.delete(hash)
		if (existing.sidHash) sidSessions.get(existing.sidHash)?.delete(hash)
		return 1
	}

	return {
		available: true,
		connectionIds: () => ['session', 'default'],
		has: () => true,
		getClient: () => undefined,
		ping: async () => 0.1,
		close: async () => {},
		evalScript: async (script, input) => {
			let reply: unknown
			switch (script.name) {
				case 'forum.session.create': {
					const [hash = '', userId = '', sidHash = '', , expiresAtRaw = '0'] = input.args
					const expiresAt = Number(expiresAtRaw)
					sessions.set(hash, { userId, sidHash, expiresAt })
					const userSet = userSessions.get(userId) ?? new Set<string>()
					userSet.add(hash)
					userSessions.set(userId, userSet)
					if (sidHash) {
						const sidSet = sidSessions.get(sidHash) ?? new Set<string>()
						sidSet.add(hash)
						sidSessions.set(sidHash, sidSet)
					}
					reply = 1
					break
				}
				case 'forum.session.touch': {
					const sessionKey = input.keys[0] ?? ''
					const hash = sessionKey.replace(/^forum:sess:/, '')
					const now = Number(input.args[0] ?? '0')
					const record = sessions.get(hash)
					if (!record || record.expiresAt <= now) {
						if (record) revokeByHash(hash)
						reply = null
					} else {
						reply = record.userId
					}
					break
				}
				case 'forum.session.revoke': {
					const hash = input.args[3] ?? ''
					reply = revokeByHash(hash)
					break
				}
				case 'forum.session.revoke-indexed': {
					const indexKey = input.keys[0] ?? ''
					const set = indexKey.startsWith('forum:user-sess:')
						? userSessions.get(indexKey.slice('forum:user-sess:'.length))
						: sidSessions.get(indexKey.slice('forum:sid-sess:'.length))
					let count = 0
					if (set) {
						for (const hash of Array.from(set)) {
							count += revokeByHash(hash)
						}
						set.clear()
					}
					reply = count
					break
				}
				case 'forum.login-state.put': {
					const key = input.keys[0] ?? ''
					const [value = '', ttlRaw = '60000'] = input.args
					loginStates.set(key, { value, expiresAt: Date.now() + Number(ttlRaw) })
					reply = 'OK'
					break
				}
				case 'forum.login-state.take': {
					const key = input.keys[0] ?? ''
					const entry = loginStates.get(key)
					loginStates.delete(key)
					reply = entry && entry.expiresAt > Date.now() ? entry.value : null
					break
				}
				default:
					throw new Error(`Unsupported Redis script in memory test store: ${script.name}`)
			}
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- matches RuntimeRedisManager evalScript decode contract
			return script.decode ? script.decode(reply) : (reply as never)
		},
	}
}

class CookieJar {
	private readonly cookies = new Map<string, string>()

	ingest(response: Response): void {
		const values = response.headers.getSetCookie()
		const headerCookie = response.headers.get('set-cookie')
		const entries = values.length > 0 ? values : headerCookie ? [headerCookie] : []
		for (const raw of entries) {
			const [pair = '', ...attrs] = raw.split(';')
			const eqIdx = pair.indexOf('=')
			if (eqIdx <= 0) continue
			const name = pair.slice(0, eqIdx).trim()
			const val = pair.slice(eqIdx + 1).trim()
			const maxAgeZero = attrs.some((attr) => /^max-age=0$/i.test(attr.trim()))
			if (maxAgeZero || val === '') {
				this.cookies.delete(name)
			} else {
				this.cookies.set(name, val)
			}
		}
	}

	header(): string | undefined {
		if (this.cookies.size === 0) return undefined
		return [...this.cookies.entries()].map(([name, val]) => `${name}=${val}`).join('; ')
	}
}

interface IsolatedWebHarness extends AsyncDisposable {
	readonly db: RuntimeDatabase
	readonly testLoginToken: string
	request(path: string, init?: RequestInit & { jar?: CookieJar }): Promise<Response>
	json<T>(
		path: string,
		schema: z.ZodType<T>,
		init?: Omit<RequestInit, 'body'> & { body?: unknown; jar?: CookieJar },
	): Promise<{ status: number; headers: Headers; body: T }>
	close(): Promise<void>
}

async function bootIsolatedV2Web(): Promise<IsolatedWebHarness> {
	const dataDir = await mkdtemp(resolve(tmpdir(), 'pluxum-v2-web-accept-'))
	tempDirs.push(dataDir)
	const pgDir = resolve(dataDir, 'pgdata')

	const pglite = await PGlite.create(pgDir)
	const db = await createPgliteRuntimeDatabase(pglite, { ownsClient: true })
	const redis = createMemorySessionRedis()

	const testLoginToken = `synth-test-token-${crypto.randomUUID()}`
	const testLoginTokenSha256 = createHash('sha256').update(testLoginToken).digest('hex')

	const harness = await createTestRuntime({ db, redis })
	const { runtime, app: httpApp } = harness

	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(ForumMarkdownPlugin)
	harness.register(ForumCachePlugin)
	harness.register(ForumAuthPlugin, {
		rawRedisKeys: true,
		initialConfig: {
			publicOrigin: ORIGIN,
			testLoginTokenSha256,
		},
	})
	harness.register(ForumAccountsPlugin, { migrations: ACCOUNTS_MIGRATIONS_DIR })
	harness.register(ForumApiPlugin)
	harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
	harness.register(ForumModerationPlugin, { migrations: MODERATION_MIGRATIONS_DIR })
	harness.register(ForumRatesPlugin)
	harness.register(ForumNotificationsPlugin, { migrations: NOTIFICATIONS_MIGRATIONS_DIR })
	harness.register(ForumTagsPlugin, { migrations: TAGS_MIGRATIONS_DIR })
	harness.register(ForumAttachmentsPlugin, { migrations: ATTACHMENTS_MIGRATIONS_DIR })
	harness.register(ForumSearchPlugin, { migrations: SEARCH_MIGRATIONS_DIR })

	await runtime.startAll()

	const failed = runtime.list().filter((entry) => entry.status !== 'running')
	if (failed.length > 0) {
		throw new Error(
			`Plugins failed to boot: ${failed.map((f) => `${f.id}(${f.status}:${f.error?.message ?? ''})`).join(', ')}`,
		)
	}

	setInProcessApiFetch(async (req) => httpApp.request(req))

	const request = async (
		path: string,
		init: RequestInit & { jar?: CookieJar } = {},
	): Promise<Response> => {
		const { jar, ...rest } = init
		const headers = new Headers(rest.headers)
		const method = (rest.method ?? 'GET').toUpperCase()
		if (method !== 'GET' && method !== 'HEAD' && !headers.has('origin')) {
			headers.set('origin', ORIGIN)
		}
		if (jar) {
			const cookie = jar.header()
			if (cookie && !headers.has('cookie')) headers.set('cookie', cookie)
		}
		const url = path.startsWith('http')
			? path
			: `${ORIGIN}${path.startsWith('/') ? path : `/${path}`}`
		const res = await httpApp.request(url, { ...rest, headers })
		jar?.ingest(res)
		return res
	}

	const json = async <T>(
		path: string,
		schema: z.ZodType<T>,
		init: Omit<RequestInit, 'body'> & { body?: unknown; jar?: CookieJar } = {},
	) => {
		const { body, ...rest } = init
		const headers = new Headers(rest.headers)
		if (body !== undefined && !headers.has('content-type')) {
			headers.set('content-type', 'application/json')
		}
		const res = await request(path, {
			...rest,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
		})
		const text = await res.text()
		const raw: unknown = text ? JSON.parse(text) : undefined
		return { status: res.status, headers: res.headers, body: schema.parse(raw) }
	}

	let closed = false
	const close = async () => {
		if (closed) return
		closed = true
		await harness.close().catch(() => {})
		await db.close().catch(() => {})
	}

	return {
		db,
		testLoginToken,
		request,
		json,
		close,
		[Symbol.asyncDispose]: close,
	}
}

function expectRedirect(value: unknown): Response {
	if (!(value instanceof Response)) {
		throw new Error(`Expected redirect Response, got ${JSON.stringify(value)}`)
	}
	expect(value.status).toBeGreaterThanOrEqual(300)
	expect(value.status).toBeLessThan(400)
	return value
}

const PingResponse = z.object({ status: z.string(), service: z.string() })
const MetaResponse = z.looseObject({
	viewer: z.looseObject({
		user: z.looseObject({ id: z.string() }).nullable(),
		permissions: z.array(z.string()),
	}),
	auth: z.looseObject({ password: z.boolean() }),
	search: z.object({ available: z.boolean() }),
})
const UserIdResponse = z.object({ userId: z.string() })
const AccountsMeResponse = z.looseObject({
	account: z.looseObject({ email: z.string(), emailVerified: z.boolean() }).nullable(),
})
const ErrorResponse = z.object({
	error: z.looseObject({ code: z.string(), key: z.string().optional() }),
})
const CategoryResponse = z.looseObject({ id: z.string(), slug: z.string() })
const LimitsResponse = z.object({
	attachmentMaxBytes: z.number(),
	avatarMaxBytes: z.number(),
	documentTypes: z.array(z.string()),
})
const AttachmentResponse = z.object({
	id: z.string(),
	url: z.string(),
	filename: z.string(),
	contentType: z.string(),
	size: z.number(),
	isImage: z.boolean(),
})
const ThreadDetailResponse = z.looseObject({
	thread: z.looseObject({ id: z.string(), ref: z.string(), title: z.string() }),
	posts: z.looseObject({
		items: z.array(
			z.looseObject({
				id: z.string(),
				bodyHtml: z.string(),
				ext: z.record(z.string(), z.unknown()),
			}),
		),
	}),
})
const PostResponse = z.looseObject({ id: z.string(), number: z.number() })
const SearchPageResponse = z.looseObject({
	total: z.number(),
	items: z.array(
		z.looseObject({
			postId: z.string(),
			postNumber: z.number(),
			threadId: z.string(),
			opening: z.boolean(),
			title: z.string(),
			snippetHtml: z.string(),
		}),
	),
})

describe('v2 Web isolated integration acceptance', () => {
	it('verifies registration/login, category setup, attachment upload/download, posting, and search indexing/query', async () => {
		await using env = await bootIsolatedV2Web()
		const aliceJar = new CookieJar()
		const bobJar = new CookieJar()
		const adminJar = new CookieJar()

		// 1. Public health & meta check
		const ping = await env.json('/api/forum/ping', PingResponse)
		expect(ping.status).toBe(200)
		expect(ping.body).toEqual({ status: 'ok', service: 'forum-api' })
		expect(ping.headers.get(PLUGIN_EPOCH_HEADER)).toBeTruthy()

		const guestMeta = await env.json('/api/forum/meta', MetaResponse)
		expect(guestMeta.status).toBe(200)
		expect(guestMeta.body.viewer.user).toBeNull()
		expect(guestMeta.body.auth.password).toBe(true)
		expect(guestMeta.body.search.available).toBe(true)

		// 2. Synthetic account registration (Alice & Bob)
		const aliceEmail = 'alice-accept@example.invalid'
		const alicePassword = 'AcceptPass!2026'
		const aliceReg = await env.json('/api/forum/accounts/register', UserIdResponse, {
			method: 'POST',
			jar: aliceJar,
			headers: { 'x-forwarded-for': '203.0.113.10' },
			body: {
				email: aliceEmail,
				password: alicePassword,
				displayName: '验收用户Alice',
			},
		})
		expect(aliceReg.status).toBe(201)
		expect(aliceReg.body.userId).toBeTruthy()
		expect(aliceJar.header()).toContain('forum_session=')

		const aliceMe = await env.json('/api/forum/accounts/me', AccountsMeResponse, { jar: aliceJar })
		expect(aliceMe.status).toBe(200)
		expect(aliceMe.body.account?.email).toBe(aliceEmail)
		expect(aliceMe.body.account?.emailVerified).toBe(true)

		// Cross-site Origin must be rejected (403 request.cross_site)
		const crossSite = await env.json('/api/forum/accounts/login', ErrorResponse, {
			method: 'POST',
			headers: { origin: 'https://evil.example.invalid' },
			body: { email: aliceEmail, password: alicePassword },
		})
		expect(crossSite.status).toBe(403)
		expect(crossSite.body.error.key).toBe('request.cross_site')

		// Wrong password must fail
		const badLogin = await env.json('/api/forum/accounts/login', ErrorResponse, {
			method: 'POST',
			body: { email: aliceEmail, password: 'WrongPassword!123' },
		})
		expect(badLogin.status).toBe(422)
		expect(badLogin.body.error.key).toBe('account.credentials')

		// Logout clears session cookie
		const logoutRes = await env.request('/api/forum/auth/logout', {
			method: 'POST',
			jar: aliceJar,
		})
		expect(logoutRes.status).toBe(303)
		expect(aliceJar.header()).toBeUndefined()

		const afterLogoutMeta = await env.json('/api/forum/meta', MetaResponse, { jar: aliceJar })
		expect(afterLogoutMeta.body.viewer.user).toBeNull()

		// Re-login through Web `routes/login.tsx` SSR form action
		const loginForm = new FormData()
		loginForm.set('intent', 'login')
		loginForm.set('returnTo', '/search')
		loginForm.set('email', aliceEmail)
		loginForm.set('password', alicePassword)
		const webLoginRes = expectRedirect(
			await loginRouteAction({
				request: new Request(`${ORIGIN}/login`, {
					method: 'POST',
					headers: { origin: ORIGIN },
					body: loginForm,
				}),
				url: new URL(`${ORIGIN}/login`),
				pattern: '/login',
				params: {},
				context: new RouterContextProvider(),
			}),
		)
		expect(webLoginRes.headers.get('location')).toBe('/search')
		aliceJar.ingest(webLoginRes)
		expect(aliceJar.header()).toContain('forum_session=')

		const aliceMeta = await env.json('/api/forum/meta', MetaResponse, { jar: aliceJar })
		expect(aliceMeta.body.viewer.user?.id).toBe(aliceReg.body.userId)
		expect(aliceMeta.body.viewer.permissions).toContain('attachments.upload')

		const bobReg = await env.json('/api/forum/accounts/register', UserIdResponse, {
			method: 'POST',
			jar: bobJar,
			headers: { 'x-forwarded-for': '203.0.113.11' },
			body: {
				email: 'bob-accept@example.invalid',
				password: 'BobAccept!2026',
				displayName: '验收用户Bob',
			},
		})
		expect(bobReg.status).toBe(201)

		// 3. Synthetic admin test-login & board category creation via public API
		const adminLogin = await env.json('/api/forum/auth/test-login', UserIdResponse, {
			method: 'POST',
			jar: adminJar,
			headers: { 'x-test-login-token': env.testLoginToken },
			body: { name: 'accept-admin', admin: true },
		})
		expect(adminLogin.status).toBe(200)

		const createdCategory = await env.json('/api/forum/categories', CategoryResponse, {
			method: 'POST',
			jar: adminJar,
			body: {
				name: 'V2 集成验收',
				slug: 'v2-acceptance',
				description: '隔离测试用临时版块',
			},
		})
		expect(createdCategory.status).toBe(201)
		expect(createdCategory.body.slug).toBe('v2-acceptance')

		// 4. Attachment upload & download (image + text document)
		const guestUpload = await env.json(
			`/api/forum/ext/${ATTACHMENTS_EXT_ID}/upload`,
			ErrorResponse,
			{
				method: 'POST',
				body: {
					filename: 'guest.png',
					contentType: 'image/png',
					dataBase64: TINY_PNG.toString('base64'),
				},
			},
		)
		expect(guestUpload.status).toBe(401)

		const limits = await env.json(`/api/forum/ext/${ATTACHMENTS_EXT_ID}/limits`, LimitsResponse)
		expect(limits.status).toBe(200)
		expect(limits.body.attachmentMaxBytes).toBeGreaterThan(0)
		expect(limits.body.documentTypes).toContain('text/plain')

		const pngUpload = await env.json(
			`/api/forum/ext/${ATTACHMENTS_EXT_ID}/upload`,
			AttachmentResponse,
			{
				method: 'POST',
				jar: aliceJar,
				body: {
					filename: 'acceptance-pixel.png',
					contentType: 'image/png',
					dataBase64: TINY_PNG.toString('base64'),
				},
			},
		)
		expect(pngUpload.status).toBe(200)
		expect(pngUpload.body.isImage).toBe(true)
		expect(pngUpload.body.contentType).toBe('image/png')
		expect(pngUpload.body.url).toBe(
			`/api/forum/ext/${ATTACHMENTS_EXT_ID}/files/${pngUpload.body.id}`,
		)

		const textPayload = Buffer.from('Pluxum v2 acceptance attachment payload: 量子检索验证文档\n')
		const txtUpload = await env.json(
			`/api/forum/ext/${ATTACHMENTS_EXT_ID}/upload`,
			AttachmentResponse,
			{
				method: 'POST',
				jar: aliceJar,
				body: {
					filename: 'notes.txt',
					contentType: 'text/plain',
					dataBase64: textPayload.toString('base64'),
				},
			},
		)
		expect(txtUpload.status).toBe(200)
		expect(txtUpload.body.isImage).toBe(false)
		expect(txtUpload.body.contentType).toBe('text/plain')

		// Unattached uploads are only visible to their uploader until a public post references them.
		expect((await env.request(pngUpload.body.url)).status).toBe(404)

		const downloadedPng = await env.request(pngUpload.body.url, { jar: aliceJar })
		expect(downloadedPng.status).toBe(200)
		expect(downloadedPng.headers.get('content-type')).toBe('image/png')
		expect(downloadedPng.headers.get('x-content-type-options')).toBe('nosniff')
		expect(downloadedPng.headers.get('content-disposition')).toContain('inline')
		const pngEtag = downloadedPng.headers.get('etag') ?? ''
		expect(pngEtag).not.toBe('')
		expect(Buffer.from(await downloadedPng.arrayBuffer())).toEqual(TINY_PNG)

		const cachedPng = await env.request(pngUpload.body.url, {
			jar: aliceJar,
			headers: { 'if-none-match': pngEtag },
		})
		expect(cachedPng.status).toBe(304)

		const downloadedTxt = await env.request(txtUpload.body.url, { jar: aliceJar })
		expect(downloadedTxt.status).toBe(200)
		expect(downloadedTxt.headers.get('content-type')).toBe('text/plain')
		expect(downloadedTxt.headers.get('content-disposition')).toContain('attachment')
		expect(Buffer.from(await downloadedTxt.arrayBuffer())).toEqual(textPayload)

		// 5. Posting via Web `routes/thread-new.tsx` action + reply via API
		const threadTitle = '量子检索与单进程架构验收主题'
		const threadBody = [
			'这是 V2 Web 隔离集成测试发出的主题正文，包含 **Markdown** 与 `PluxumAcceptanceTopic`。',
			'',
			`![验收图片](${pngUpload.body.url})`,
			`[验收附件](${txtUpload.body.url})`,
		].join('\n')

		const newThreadForm = new FormData()
		newThreadForm.set('category', 'v2-acceptance')
		newThreadForm.set('title', threadTitle)
		newThreadForm.set('body', threadBody)
		const webCreateRes = expectRedirect(
			await threadNewRouteAction({
				request: new Request(`${ORIGIN}/c/v2-acceptance/new`, {
					method: 'POST',
					headers: {
						origin: ORIGIN,
						cookie: aliceJar.header() ?? '',
					},
					body: newThreadForm,
				}),
				url: new URL(`${ORIGIN}/c/v2-acceptance/new`),
				pattern: '/c/:slug/new',
				params: { slug: 'v2-acceptance' },
				context: new RouterContextProvider(),
			}),
		)
		const redirectLocation = webCreateRes.headers.get('location') ?? ''
		expect(redirectLocation).toMatch(/^\/c\/v2-acceptance\/t\/\d+/)
		const threadRef = redirectLocation.split('/').at(-1) ?? ''
		expect(threadRef).not.toBe('')

		// Read thread detail via public API
		const detailRes = await env.json(`/api/forum/threads/${threadRef}`, ThreadDetailResponse)
		expect(detailRes.status).toBe(200)
		expect(detailRes.body.thread.title).toBe(threadTitle)
		expect(detailRes.body.posts.items).toHaveLength(1)
		const openingPost = detailRes.body.posts.items[0]
		if (!openingPost) throw new Error('Expected opening post in thread detail')
		expect(openingPost.bodyHtml).toContain('<strong>Markdown</strong>')
		expect(openingPost.ext[ATTACHMENTS_EXT_ID]).toEqual({
			items: [
				expect.objectContaining({ id: pngUpload.body.id, isImage: true }),
				expect.objectContaining({ id: txtUpload.body.id, isImage: false }),
			],
		})

		// Bob posts a reply via public API
		const replyRes = await env.json(
			`/api/forum/threads/${detailRes.body.thread.id}/posts`,
			PostResponse,
			{
				method: 'POST',
				jar: bobJar,
				body: {
					body: '这是第二位合成测试用户 Bob 的回复，验证 `PluxumAcceptanceReply` 与中文分词检索。',
				},
			},
		)
		expect(replyRes.status).toBe(201)
		expect(replyRes.body.number).toBe(2)

		// Verify Web `routes/thread.tsx` loader returns both posts & attachment metadata
		const webThreadUrl = `${ORIGIN}/c/v2-acceptance/t/${threadRef}`
		const webThreadData = await threadRouteLoader({
			request: new Request(webThreadUrl, {
				headers: { cookie: aliceJar.header() ?? '' },
			}),
			url: new URL(webThreadUrl),
			pattern: '/c/:slug/t/:id',
			params: { slug: 'v2-acceptance', id: threadRef },
			context: new RouterContextProvider(),
		})
		expect(webThreadData.thread.replyCount).toBe(1)
		expect(webThreadData.posts.items).toHaveLength(2)

		// 6. Search indexing & querying via public API and Web `routes/search.tsx` loader
		const titleSearch = await env.json(
			`/api/forum/search?q=${encodeURIComponent('量子检索')}`,
			SearchPageResponse,
		)
		expect(titleSearch.status).toBe(200)
		expect(titleSearch.body.total).toBe(1)
		expect(titleSearch.body.items[0]).toMatchObject({
			postId: openingPost.id,
			threadId: detailRes.body.thread.id,
			opening: true,
			title: threadTitle,
		})

		const replySearch = await env.json(
			`/api/forum/search?q=${encodeURIComponent('PluxumAcceptanceReply')}`,
			SearchPageResponse,
		)
		expect(replySearch.status).toBe(200)
		expect(replySearch.body.total).toBe(1)
		expect(replySearch.body.items[0]).toMatchObject({
			postId: replyRes.body.id,
			postNumber: 2,
			opening: false,
		})
		expect(replySearch.body.items[0]?.snippetHtml).toContain('<mark>')

		// threadsOnly=true excludes non-opening replies
		const threadsOnlySearch = await env.json(
			`/api/forum/search?q=${encodeURIComponent('PluxumAcceptanceReply')}&threadsOnly=true`,
			SearchPageResponse,
		)
		expect(threadsOnlySearch.status).toBe(200)
		expect(threadsOnlySearch.body.total).toBe(0)

		// Filter by categoryId & authorId
		const filteredSearch = await env.json(
			`/api/forum/search?q=${encodeURIComponent('中文分词')}&categoryId=${createdCategory.body.id}&authorId=${bobReg.body.userId}`,
			SearchPageResponse,
		)
		expect(filteredSearch.status).toBe(200)
		expect(filteredSearch.body.total).toBe(1)
		expect(filteredSearch.body.items[0]?.postId).toBe(replyRes.body.id)

		// Web `routes/search.tsx` loader integration
		const webSearchUrl = `${ORIGIN}/search?q=${encodeURIComponent('量子检索')}`
		const webSearchData = await searchRouteLoader({
			request: new Request(webSearchUrl),
			url: new URL(webSearchUrl),
			pattern: '/search',
			params: {},
			context: new RouterContextProvider(),
		})
		expect(webSearchData.available).toBe(true)
		expect(webSearchData.results?.total).toBe(1)
		expect(webSearchData.results?.items[0]?.threadId).toBe(detailRes.body.thread.id)

		// Edit reply updates search index synchronously
		const editReply = await env.json(`/api/forum/posts/${replyRes.body.id}`, PostResponse, {
			method: 'PATCH',
			jar: bobJar,
			body: { body: '更新后的回复内容：UpdatedSearchMarkerToken。' },
		})
		expect(editReply.status).toBe(200)

		const oldTermAfterEdit = await env.json(
			`/api/forum/search?q=${encodeURIComponent('PluxumAcceptanceReply')}`,
			SearchPageResponse,
		)
		expect(oldTermAfterEdit.body.total).toBe(0)

		const newTermAfterEdit = await env.json(
			`/api/forum/search?q=${encodeURIComponent('UpdatedSearchMarkerToken')}`,
			SearchPageResponse,
		)
		expect(newTermAfterEdit.body.total).toBe(1)

		// Delete reply removes it from search index
		const deleteReply = await env.request(`/api/forum/posts/${replyRes.body.id}`, {
			method: 'DELETE',
			jar: bobJar,
		})
		expect(deleteReply.status).toBe(204)

		const afterDelete = await env.json(
			`/api/forum/search?q=${encodeURIComponent('UpdatedSearchMarkerToken')}`,
			SearchPageResponse,
		)
		expect(afterDelete.body.total).toBe(0)
	}, 30_000)
})

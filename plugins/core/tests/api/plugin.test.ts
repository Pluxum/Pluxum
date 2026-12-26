import {
	CORE_MIGRATIONS_DIR,
	ForumApiPlugin,
	ForumCorePlugin,
	type Authentication,
	type AuthFailure,
	type ForumAuth,
	type Logout,
} from '../../src/index.ts'
import type {
	AdminPermissionCheckDto,
	CategoryDto,
	CategoryThreadsDto,
	MetaDto,
	PostDto,
	ThreadDetailDto,
	ThreadDto,
	UserDto,
	UserProfileDto,
} from '@pluxum/domain'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin, type PluxumPluginClass } from '@pluxum/sdk'
import { Result } from 'better-result'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

const MISSING_ID = '00000000-0000-4000-8000-000000000000'

/** An error body: its code and a message, and the key (with params) when the API sends one. */
const error = (code: string, key?: string, params?: Record<string, string | number>) => ({
	error: {
		code,
		message: expect.any(String),
		...(key === undefined ? {} : { key }),
		...(params === undefined ? {} : { params }),
	},
})

const ORIGIN = 'https://forum.test'
const CLEARED: Logout = { setCookie: 'session=; Max-Age=0', providerUrl: null }

/**
 * Stand-in identity provider: the `x-test-user` header names the account a request acts as
 * (`down` plays a session store that cannot be reached). The real flows are tested in the auth tests.
 */
class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	/** Toggled by a test to play a configured token hash. */
	static testLoginOn = false

	override setup(): ForumAuth {
		return this
	}

	registerRequestAuthenticator(): () => void {
		return () => {}
	}

	registerMailer(): () => void {
		return () => {}
	}

	mailer(): undefined {
		return undefined
	}

	registerPasswordLogin(): () => void {
		return () => {}
	}

	registerPasswordVerifier(): () => void {
		return () => {}
	}

	verifyPassword(): Promise<boolean | null> {
		return Promise.resolve(null)
	}

	registerPasswordPresence(): () => void {
		return () => {}
	}

	hasPassword(): Promise<boolean> {
		return Promise.resolve(false)
	}

	registerReauthHandler(): () => void {
		return () => {}
	}

	sudoMethods(): Promise<readonly ('password' | 'passkey' | 'oidc')[]> {
		return Promise.resolve(['oidc'])
	}

	beginReauth(): Promise<Result<string, AuthFailure>> {
		return Promise.resolve(Result.ok('https://idp.test/authorize?prompt=login&max_age=0'))
	}

	adminSubjects(): readonly string[] {
		return []
	}

	loginAvailable(): boolean {
		return true
	}

	passwordLoginAvailable(): boolean {
		return false
	}

	providerLabel(): string | null {
		return null
	}

	providerLabelI18n(): undefined {
		return undefined
	}

	authenticate(request: Request): Promise<Authentication> {
		const user = request.headers.get('x-test-user')
		if (user === null) return Promise.resolve({ status: 'guest' })
		if (user === 'down') return Promise.resolve({ status: 'unavailable' })
		return Promise.resolve({ status: 'authenticated', userId: user })
	}

	allowsOrigin(request: Request): boolean {
		const origin = request.headers.get('origin')
		return origin === null || origin === ORIGIN
	}

	beginLogin(_request: Request, returnTo: string | null) {
		return Promise.resolve(
			Result.ok({
				url: `https://idp.test/authorize?returnTo=${returnTo}`,
				setCookie: 'login=abc; HttpOnly',
			}),
		)
	}

	completeCallback(request: Request) {
		const params = new URL(request.url).searchParams
		if (params.get('mode') === 'reauth-ok') {
			return Promise.resolve(
				Result.ok({ kind: 'reauth' as const, returnTo: '/admin/plugins?sudo=ok' }),
			)
		}
		if (params.get('mode') === 'reauth-fail') {
			return Promise.resolve(
				Result.err({
					code: 'rejected' as const,
					message: '身份验证失败',
					returnTo: '/admin/plugins?sudo=mismatch',
				}),
			)
		}
		return Promise.resolve(
			params.has('code')
				? Result.ok({
						kind: 'login' as const,
						returnTo: '/t/42',
						setCookie: 'session=abc; HttpOnly',
					})
				: Result.err({ code: 'rejected' as const, message: '登录已取消' }),
		)
	}

	logout(): Promise<Logout> {
		return Promise.resolve(CLEARED)
	}

	async logoutEverywhere(request: Request) {
		const authentication = await this.authenticate(request)
		return authentication.status === 'authenticated'
			? Result.ok(CLEARED)
			: Result.err({ code: 'unauthenticated' as const, message: '请先登录' })
	}

	revokeUserSessions(): Promise<number> {
		return Promise.resolve(0)
	}

	backchannelLogout(logoutToken: string) {
		return Promise.resolve(
			logoutToken === 'valid'
				? Result.ok(1)
				: Result.err({ code: 'rejected' as const, message: 'Invalid logout token' }),
		)
	}

	publicOrigin(): string | null {
		return null
	}

	openSession(): never {
		throw new Error('not used')
	}

	testLoginAvailable(): boolean {
		return FakeAuth.testLoginOn
	}

	testLogin(token: string | null, input: { name: string; admin?: boolean }) {
		return Promise.resolve(
			token === 'good'
				? Result.ok({ userId: `test-${input.name}`, setCookie: 'forum_session=abc; Path=/' })
				: Result.err({ code: 'rejected' as const, message: 'bad token' }),
		)
	}
}

/** An extension with three actions behind the ext ingress, to observe its contract. */
class EchoExtPlugin extends definePlugin({ id: 'test-echo', inject: ['api'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.api.registerExtAction({
				extId: 'test-echo',
				action: 'shout',
				method: 'POST',
				login: true,
				input: z.object({ text: z.string().max(10) }),
				output: z.object({ text: z.string(), by: z.string() }),
				handle: ({ principal, input }) => {
					if (input.text === 'taken') {
						return Promise.resolve(Result.err({ code: 'conflict' as const, message: '已存在' }))
					}
					// `internal` is not part of the output schema and must not reach the caller.
					const answer = {
						text: input.text.toUpperCase(),
						by: principal.userId ?? '',
						internal: 'server only',
					}
					return Promise.resolve(Result.ok(answer))
				},
			}),
		)
		this.ctx.onDispose(
			this.api.registerExtAction({
				extId: 'test-echo',
				action: 'whoami',
				method: 'GET',
				login: false,
				input: z.object({ tag: z.string().optional() }),
				output: z.object({ roles: z.array(z.string()), tag: z.string() }),
				handle: ({ principal, input }) =>
					Promise.resolve(Result.ok({ roles: [...principal.roles], tag: input.tag ?? '' })),
			}),
		)
		this.ctx.onDispose(
			this.api.registerExtAction({
				extId: 'test-echo',
				action: 'broken',
				method: 'GET',
				login: false,
				input: z.object({}),
				output: z.object({ count: z.number() }),
				// @ts-expect-error -- deliberately answers outside its own output schema
				handle: () => Promise.resolve(Result.ok({ count: 'many' })),
			}),
		)
	}
}

async function start(extra: PluxumPluginClass[] = []) {
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	for (const plugin of extra) harness.register(plugin)
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('The forum service is not active')
	const api = harness.runtime.getService('api')
	if (!api) throw new Error('ForumApiPlugin service is not active')
	expect(api).not.toBeInstanceOf(ForumApiPlugin)
	expect(api).not.toHaveProperty('ctx')
	return { harness, core, api, [Symbol.asyncDispose]: () => harness.close() }
}

/** Starts the API and returns a client acting as a new account with the given elevated roles. */
async function startAs(roles: ('moderator' | 'admin')[]) {
	const env = await start()
	const user = (await env.core.ensureUser({ subject: 'test:user', displayName: 'Dev' })).unwrap()
	await Promise.all(roles.map((role) => env.core.grantRole(user.id, role)))
	return { ...env, apiClient: client(env.harness, { 'x-test-user': user.id }) }
}

function client(harness: TestRuntimeHarness, identity: Record<string, string> = {}) {
	const send = (
		method: string,
		path: string,
		payload?: unknown,
		headers: Record<string, string> = {},
	) =>
		harness.request(
			new Request(`http://pluxum.test/api/forum${path}`, {
				method,
				headers: {
					...identity,
					...(payload === undefined ? {} : { 'content-type': 'application/json' }),
					...headers,
				},
				body: payload === undefined ? undefined : JSON.stringify(payload),
				redirect: 'manual',
			}),
		)
	const call = async (
		method: string,
		path: string,
		payload?: unknown,
		headers?: Record<string, string>,
	) => {
		const response = await send(method, path, payload, headers)
		const text = await response.text()
		// Parsed JSON stays untyped here; each test states the DTO it expects.
		const body = text ? JSON.parse(text) : undefined
		return { status: response.status, body }
	}
	return {
		send,
		call,
		/** Calls an endpoint that must succeed and returns its body. */
		async ok<T>(method: string, path: string, body?: unknown): Promise<T> {
			const response = await call(method, path, body)
			expect(response.status).toBeLessThan(300)
			const value: T = response.body
			return value
		},
	}
}

/** Where a response redirects to and which cookie it sets. */
async function redirected(response: Promise<Response>) {
	const { status, headers } = await response
	return { status, location: headers.get('location'), cookie: headers.get('set-cookie') }
}

describe('ForumApiPlugin', () => {
	it('serves the read API to guests and refuses their writes', async () => {
		await using env = await start()
		const { harness } = env
		const api = client(harness)

		expect(await api.ok('GET', '/ping')).toMatchObject({ status: 'ok', service: 'forum-api' })
		const meta = await api.ok<MetaDto>('GET', '/meta')
		expect(meta.viewer).toEqual({
			user: null,
			roles: ['guest'],
			permissions: ['category.view'],
			can: { manageCategories: false, manageRoles: false, postNote: false },
			following: { available: false, any: false },
		})
		expect(meta.roleList.map((role) => role.id)).toEqual(['admin', 'moderator', 'member', 'guest'])
		expect(meta.auth).toEqual({
			loginAvailable: true,
			provider: true,
			providerLabel: null,
			password: false,
		})
		expect(meta.limits.threadTitleMax).toBeGreaterThan(0)
		// No extension runs yet: nothing fills a slot and no page-only extension is registered.
		expect(meta.uiSlots).toEqual([])
		expect(meta.extensions).toEqual([])
		expect(meta.limits.noteBodyMax).toBe(500)
		expect(meta.stream).toMatchObject({ slug: 'stream', name: '动态' })
		// The stream the core's migration seeds is the only category so far.
		expect(await api.ok('GET', '/categories')).toEqual({
			items: [expect.objectContaining({ slug: 'stream', kind: 'stream' })],
		})

		expect(await api.call('POST', '/categories', { name: 'General' })).toEqual({
			status: 401,
			body: error('unauthenticated', 'auth.required'),
		})
		expect(
			await api.call('POST', '/threads', { categoryId: MISSING_ID, title: 't', body: 'b' }),
		).toMatchObject({ status: 401 })
		expect(await api.call('GET', `/users/${MISSING_ID}/roles`)).toMatchObject({ status: 401 })
		expect(await api.call('PUT', `/users/${MISSING_ID}/roles/moderator`, {})).toMatchObject({
			status: 401,
		})
	})

	it('runs the forum end to end as a logged-in admin', async () => {
		await using env = await startAs(['admin'])
		const { apiClient: api } = env

		const meta = await api.ok<MetaDto>('GET', '/meta')
		expect(meta.viewer).toMatchObject({
			user: { displayName: 'Dev' },
			roles: ['member', 'admin'],
			can: { manageCategories: true, manageRoles: true },
		})
		expect(meta.viewer.permissions).toContain('roles.manage')

		// Roles, given and taken through the API by someone who may manage them.
		const selfId = meta.viewer.user?.id ?? ''
		expect(await api.ok('GET', `/users/${selfId}/roles`)).toMatchObject({
			roles: [{ roleId: 'admin', categoryId: null, expiresAt: null }],
			canManage: true,
		})
		expect(await api.call('PUT', `/users/${selfId}/roles/moderator`, {})).toMatchObject({
			status: 204,
		})
		expect(await api.call('PUT', `/users/${selfId}/roles/member`, {})).toMatchObject({
			status: 422,
			body: error('invalid', 'role.implied'),
		})
		expect(await api.call('DELETE', `/users/${selfId}/roles/admin`)).toMatchObject({
			status: 422,
			body: error('invalid', 'role.last_admin'),
		})
		expect(await api.call('DELETE', `/users/${selfId}/roles/moderator`)).toMatchObject({
			status: 204,
		})

		const created = await api.call('POST', '/categories', { name: 'General', position: 1 })
		expect(created.status).toBe(201)
		const category: CategoryDto = created.body
		expect(category).toMatchObject({ slug: 'general', threadCount: 0 })

		// Category-scoped role assignment via API (PUT with categoryId, DELETE with ?categoryId=).
		expect(
			await api.call('PUT', `/users/${selfId}/roles/moderator`, { categoryId: category.id }),
		).toMatchObject({ status: 204 })
		expect(await api.ok('GET', `/users/${selfId}/roles`)).toMatchObject({
			roles: expect.arrayContaining([
				{ roleId: 'admin', categoryId: null, expiresAt: null },
				{ roleId: 'moderator', categoryId: category.id, expiresAt: null },
			]),
			canManage: true,
		})
		expect(
			await api.call('DELETE', `/users/${selfId}/roles/moderator?categoryId=${category.id}`),
		).toMatchObject({ status: 204 })
		expect(await api.ok('GET', `/users/${selfId}/roles`)).toMatchObject({
			roles: [{ roleId: 'admin', categoryId: null, expiresAt: null }],
			canManage: true,
		})

		const thread = await api.ok<ThreadDto>('POST', '/threads', {
			categoryId: category.id,
			title: 'Hello',
			body: 'First',
		})
		expect(thread).toMatchObject({
			number: 1001,
			slug: 'hello',
			ref: '1001-hello',
		})
		const reply = await api.ok<PostDto>('POST', `/threads/${thread.ref}/posts`, { body: 'Second' })
		expect(reply).toMatchObject({ threadId: thread.id, number: 2, body: 'Second' })

		const listing = await api.ok<CategoryThreadsDto>('GET', '/categories/general/threads')
		expect(listing.category).toMatchObject({ threadCount: 1, postCount: 2 })
		expect(listing.threads.items).toHaveLength(1)
		expect(listing.can.createThread).toBe(true)

		const firstPage = await api.ok<ThreadDetailDto>('GET', `/threads/${thread.ref}?pageSize=1`)
		expect(firstPage.posts).toMatchObject({ page: 1, pageSize: 1, total: 2 })
		expect(firstPage.posts.items.map((post) => post.body)).toEqual(['First'])
		const secondPage = await api.ok<ThreadDetailDto>(
			'GET',
			`/threads/${thread.number}?page=2&pageSize=1`,
		)
		expect(secondPage.posts.items.map((post) => post.body)).toEqual(['Second'])
		expect(await api.ok('GET', `/posts/${reply.id}/location`)).toEqual({
			threadRef: thread.ref,
			postNumber: 2,
		})

		// A reply inside floor 2, its page of replies, and where floor 3 is shown.
		const inner = await api.ok<PostDto>('POST', `/threads/${thread.ref}/posts`, {
			body: 'Inside',
			parentId: reply.id,
		})
		expect(inner).toMatchObject({ number: 3, parentId: reply.id, replyTo: null })
		const expanded = await api.ok<ThreadDetailDto>('GET', `/threads/${thread.ref}?expand=2`)
		expect(expanded.posts.total).toBe(2)
		expect(expanded.posts.items[1].replies).toMatchObject({ total: 1 })
		expect(await api.ok('GET', `/posts/${reply.id}/replies`)).toMatchObject({
			total: 1,
			items: [{ id: inner.id }],
		})
		expect(await api.ok('GET', `/threads/${thread.ref}/floors/3?pageSize=1`)).toEqual({
			threadRef: thread.ref,
			floor: 3,
			page: 2,
			parentFloor: 2,
		})
		expect((await api.call('GET', `/threads/${thread.ref}/floors/9`)).status).toBe(404)

		expect(await api.ok<PostDto>('PATCH', `/posts/${reply.id}`, { body: 'Edited' })).toMatchObject({
			body: 'Edited',
		})
		expect(
			await api.ok<ThreadDto>('PATCH', `/threads/${thread.ref}`, {
				title: 'Renamed',
				locked: true,
			}),
		).toMatchObject({ title: 'Renamed', slug: 'renamed', ref: '1001-renamed', locked: true })
		expect(
			await api.ok<CategoryDto>('PATCH', `/categories/${category.id}`, { name: 'Lounge' }),
		).toMatchObject({ name: 'Lounge', slug: 'general' })

		const userId = meta.viewer.user!.id
		expect(await api.ok<UserProfileDto>('GET', `/users/dev`)).toMatchObject({
			user: { id: userId, handle: 'dev', displayName: 'Dev' },
			roles: ['member', 'admin'],
			threadCount: 1,
			noteCount: 0,
			postCount: 3,
			can: { edit: true },
		})

		// A note in the stream, turned into a topic.
		const note = await api.ok<ThreadDto>('POST', '/threads', {
			categoryId: meta.stream!.id,
			title: '',
			body: 'Short',
		})
		expect(note).toMatchObject({ kind: 'note', title: '' })
		const notes = await api.ok<UserProfileDto>('GET', '/users/dev?kind=note')
		expect(notes.threads.items.map((item) => item.opening?.body)).toEqual(['Short'])
		expect(
			await api.ok<ThreadDto>('PATCH', `/threads/${note.ref}`, {
				categoryId: category.id,
				title: 'Grown',
			}),
		).toMatchObject({ kind: 'topic', title: 'Grown', categoryId: category.id })
		expect(
			await api.ok<UserDto>('PATCH', `/users/${userId}`, {
				displayName: 'Developer',
				handle: 'developer',
			}),
		).toEqual({
			id: userId,
			handle: 'developer',
			displayName: 'Developer',
		})

		expect(await api.call('DELETE', `/posts/${reply.id}`)).toEqual({ status: 204, body: undefined })
		expect((await api.call('DELETE', `/categories/${category.id}`)).status).toBe(409)
		expect((await api.call('DELETE', `/threads/${thread.id}`)).status).toBe(204)
		expect((await api.call('GET', `/threads/${thread.id}`)).status).toBe(404)
	})

	it('refuses cross-site writes and writes it cannot attribute', async () => {
		await using env = await startAs(['admin'])
		const { harness, apiClient: api } = env
		const create = (headers: Record<string, string>) =>
			api.call('POST', '/categories', { name: `C${crypto.randomUUID()}`, slug: 'c' }, headers)

		// A browser on another site rides on the cookie; its Origin header gives it away.
		expect(await create({ origin: 'https://evil.test' })).toEqual({
			status: 403,
			body: error('forbidden', 'request.cross_site'),
		})
		expect((await create({ origin: ORIGIN })).status).toBe(201)

		// With the session store down, reads continue as a guest and writes ask to retry later.
		const down = client(harness, { 'x-test-user': 'down' })
		expect((await down.ok<MetaDto>('GET', '/meta')).viewer.roles).toEqual(['guest'])
		expect(await down.call('POST', '/categories', { name: 'Later' })).toEqual({
			status: 503,
			body: error('unavailable', 'login.unavailable'),
		})
	})

	it('drives login and logout through redirects', async () => {
		await using env = await startAs([])
		const { harness, apiClient: api } = env
		const guest = client(harness)
		expect(await redirected(guest.send('GET', '/auth/login?returnTo=/t/42'))).toEqual({
			status: 303,
			location: 'https://idp.test/authorize?returnTo=/t/42',
			cookie: 'login=abc; HttpOnly',
		})
		expect(await redirected(guest.send('GET', '/auth/callback?code=c&state=s'))).toEqual({
			status: 303,
			location: '/t/42',
			cookie: 'session=abc; HttpOnly',
		})
		// A failed login lands on a page that can explain it.
		expect(await redirected(guest.send('GET', '/auth/callback?error=access_denied'))).toEqual({
			status: 303,
			location: '/?login=rejected',
			cookie: null,
		})
		// Re-auth callbacks return to the admin page without overwriting the session cookie.
		expect(await redirected(guest.send('GET', '/auth/callback?mode=reauth-ok'))).toEqual({
			status: 303,
			location: '/admin/plugins?sudo=ok',
			cookie: null,
		})
		expect(await redirected(guest.send('GET', '/auth/callback?mode=reauth-fail'))).toEqual({
			status: 303,
			location: '/admin/plugins?sudo=mismatch',
			cookie: null,
		})

		const loggedOut = { status: 303, location: '/', cookie: CLEARED.setCookie }
		expect(await redirected(api.send('POST', '/auth/logout'))).toEqual(loggedOut)
		expect(await redirected(api.send('POST', '/auth/logout-all'))).toEqual(loggedOut)
		expect(await guest.call('POST', '/auth/logout-all')).toEqual({
			status: 401,
			body: error('unauthenticated'),
		})
		expect(
			(await api.call('POST', '/auth/logout', undefined, { origin: 'https://evil.test' })).status,
		).toBe(403)

		// The provider posts the logout token as a form.
		const backchannel = (token: string) =>
			harness.request(
				new Request('http://pluxum.test/api/forum/auth/backchannel-logout', {
					method: 'POST',
					body: new URLSearchParams({ logout_token: token }),
				}),
			)
		expect((await backchannel('valid')).status).toBe(200)
		expect((await backchannel('forged')).status).toBe(400)
	})

	it('serves test login only while it is configured, and only for the right token', async () => {
		await using env = await startAs([])
		const { harness } = env
		const testLogin = (token: string | null, body: unknown = { name: 'ada' }) => {
			const headers = new Headers({ 'content-type': 'application/json' })
			if (token !== null) headers.set('x-test-login-token', token)
			return harness.request(
				new Request('http://pluxum.test/api/forum/auth/test-login', {
					method: 'POST',
					headers,
					body: JSON.stringify(body),
				}),
			)
		}
		try {
			FakeAuth.testLoginOn = false
			expect((await testLogin('good')).status).toBe(404)

			FakeAuth.testLoginOn = true
			const ok = await testLogin('good')
			expect(ok.status).toBe(200)
			expect(ok.headers.get('set-cookie')).toContain('forum_session=abc')
			expect(await ok.json()).toEqual({ userId: 'test-ada' })
			expect((await testLogin('wrong')).status).toBe(400)
			expect((await testLogin(null)).status).toBe(400)
			expect((await testLogin('good', {})).status).toBe(400)
		} finally {
			FakeAuth.testLoginOn = false
		}
	})
})

describe('ext ingress', () => {
	it('serves contributed actions under their contract', async () => {
		await using env = await startAs([])
		const { harness, api: apiService, apiClient: api } = env
		const guest = client(harness)
		expect((await api.call('GET', '/ext/test-echo/whoami')).status).toBe(404)

		harness.register(EchoExtPlugin)
		await harness.runtime.start('test-echo')
		expect(apiService.extActionKeys()).toEqual([
			'test-echo/shout',
			'test-echo/whoami',
			'test-echo/broken',
		])

		// A read works for guests; the query is the input.
		expect(await guest.call('GET', '/ext/test-echo/whoami?tag=a&other=dropped')).toEqual({
			status: 200,
			body: { roles: ['guest'], tag: 'a' },
		})
		// A write needs a login, valid input and the right method, and comes from this site.
		expect(await guest.call('POST', '/ext/test-echo/shout', { text: 'hi' })).toEqual({
			status: 401,
			body: error('unauthenticated', 'auth.required'),
		})
		const shouted = await api.call('POST', '/ext/test-echo/shout', { text: 'hi' })
		expect(shouted).toEqual({ status: 200, body: { text: 'HI', by: expect.any(String) } })
		for (const bad of [{ text: 'much too long' }, { text: 1 }, {}, undefined]) {
			// oxlint-disable-next-line no-await-in-loop -- four small sequential requests keep the failure readable
			expect(await api.call('POST', '/ext/test-echo/shout', bad)).toEqual({
				status: 422,
				body: error('invalid', 'request.invalid'),
			})
		}
		expect((await api.call('GET', '/ext/test-echo/shout')).status).toBe(405)
		expect(
			(
				await api.call(
					'POST',
					'/ext/test-echo/shout',
					{ text: 'hi' },
					{ origin: 'https://evil.test' },
				)
			).status,
		).toBe(403)
		// The handler's own failures use the forum's error shape; a broken output is a server fault.
		expect(await api.call('POST', '/ext/test-echo/shout', { text: 'taken' })).toEqual({
			status: 409,
			body: error('conflict'),
		})
		expect(await api.call('GET', '/ext/test-echo/broken')).toEqual({
			status: 500,
			body: error('internal', 'server.internal'),
		})
		expect((await api.call('GET', '/ext/test-echo/nope')).status).toBe(404)
		expect((await api.call('GET', '/ext/other/whoami')).status).toBe(404)
	})

	it('opens /admin only to accounts with admin.access, acting as themselves', async () => {
		await using env = await startAs(['admin'])
		const { harness, core, apiClient: admin } = env
		const member = (await core.ensureUser({ subject: 'test:member', displayName: 'M' })).unwrap()
		const moderator = (await core.ensureUser({ subject: 'test:mod', displayName: 'Mod' })).unwrap()
		await core.grantRole(moderator.id, 'moderator')

		expect(await client(harness).call('GET', '/admin/roles')).toEqual({
			status: 401,
			body: error('unauthenticated', 'auth.required'),
		})
		expect(
			await client(harness, { 'x-test-user': member.id }).call('GET', '/admin/users'),
		).toMatchObject({ status: 403 })

		// admin.access opens the area; each operation still needs its own node.
		const adminRoles = await admin.ok<{ roles: { id: string }[] }>('GET', '/admin/roles')
		const modId = adminRoles.roles.find((role) => role.id === 'moderator')?.id ?? ''
		await admin.ok('PUT', `/admin/roles/${modId}/grants`, {
			node: 'admin.access',
			categoryId: null,
			value: true,
		})
		const mod = client(harness, { 'x-test-user': moderator.id })
		expect((await mod.call('GET', '/admin/users')).status).toBe(200)
		expect(await mod.call('GET', '/admin/roles')).toMatchObject({ status: 403 })

		// The built-in admin role cannot lock itself out of /admin.
		expect(
			await admin.call('PUT', '/admin/roles/admin/grants', {
				node: 'admin.access',
				categoryId: null,
				value: false,
			}),
		).toMatchObject({ status: 422, body: error('invalid', 'role.built_in') })

		// Writes from another site are refused before anything else.
		expect(
			await admin.call('POST', '/admin/roles', { name: 'X' }, { origin: 'https://evil.test' }),
		).toEqual({ status: 403, body: error('forbidden', 'request.cross_site') })

		const checked = await admin.ok<AdminPermissionCheckDto>('POST', '/admin/permissions/check', {
			target: { kind: 'user', userId: moderator.id },
			categoryId: null,
		})
		expect(checked.subject.roles).toContain('moderator')
		expect(checked.results.find((result) => result.node === 'admin.access')).toMatchObject({
			allowed: true,
			resolution: { value: true },
		})
		// A guest gets every node's answer too, with nothing that needs an account.
		const guest = await admin.ok<AdminPermissionCheckDto>('POST', '/admin/permissions/check', {
			target: { kind: 'guest' },
			categoryId: null,
		})
		expect(guest.results.map((result) => result.node)).toEqual(
			checked.results.map((result) => result.node),
		)
		expect(guest.results.filter((result) => result.allowed).map((result) => result.node)).toEqual([
			'category.view',
		])

		// Anyone may fetch a default avatar, for good: the mail that shows one has no session.
		const picture = (file: string) =>
			harness.request(new Request(`http://pluxum.test/api/forum/avatars/${file}`))
		const drawn = await picture(`${member.id}.png`)
		expect(drawn.status).toBe(200)
		expect(drawn.headers.get('content-type')).toBe('image/png')
		expect(drawn.headers.get('cache-control')).toContain('immutable')
		expect((await picture(member.id)).status).toBe(404)
		expect((await picture('member.png')).status).toBe(404)

		const tooBig = await harness.request(
			new Request('http://pluxum.test/api/forum/admin/brand/icon', {
				method: 'PUT',
				headers: { 'x-test-user': (await admin.ok<MetaDto>('GET', '/meta')).viewer.user?.id ?? '' },
				body: new Uint8Array(300 * 1024),
			}),
		)
		expect(tooBig.status).toBe(413)
	})
})

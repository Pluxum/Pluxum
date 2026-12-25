import {
	failure as keyed,
	GUEST,
	isBrandAssetKind,
	LIMITS,
	type MetaDto,
	type PageRequest,
	parseQueryInt,
	type Principal,
	type RateBucket,
	rateSubject,
} from '@pluxum/domain'
import { definePlugin, type ApiService, type HttpIngress, type RawScope } from '@pluxum/sdk'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { clientAddress } from '../auth/accounts/client-address.ts'
import type { AuthFailure, ForumAccounts, Logout } from '../auth/index.ts'
import { ACTIVITY_WAIT_MAX_MS } from '../bus.ts'
import type { ActivityWait } from '../index.ts'
import {
	ExtActionRegistry,
	ExtFileRegistry,
	type ExtActionContribution,
	type ExtActionMethod,
	type ExtFileContribution,
} from './ext.ts'
import { adminRoutes } from './admin.ts'
import {
	ApiFailure,
	errorResponse,
	noContent,
	validateJson,
	validateQuery,
	valueOf,
} from './http.ts'
import * as schema from './schemas.ts'

export { fetchPublicHttp, publicHttpUrl } from '@pluxum/runtime'

export type {
	ExtActionContribution,
	ExtActionMethod,
	ExtFileContribution,
	ExtFileObject,
} from './ext.ts'

declare module '@pluxum/sdk' {
	interface Services {
		api: ForumApiService
		ingress: HttpIngress
	}
}

/**
 * Protocol-level raw HTTP handlers on the fixed scopes (ActivityPub, WebFinger, MCP). `/nodeinfo`
 * is answered by the `well-known` handlers, and MCP lives at `/api/forum/mcp`.
 */
export type RawEndpointScope = Exclude<RawScope, 'nodeinfo'>
export type RawHandlerContribution = Readonly<{
	id: string
	scope: RawEndpointScope
	handle: (request: Request) => Promise<Response | null>
}>

/** Rendering a preview costs as much as a page of posts, and nothing of it is kept. */
const PREVIEW_RATE = { limit: 60, windowSeconds: 60, bucket: 'previews' } as const
const SEARCH_RATE = { limit: 60, windowSeconds: 60, bucket: 'searches' } as const
const AVATAR_RATE = { limit: 120, windowSeconds: 60, bucket: 'actions' } as const

/** Public prefix for every forum HTTP route. */
export const FORUM_API_PREFIX = '/api/forum'

async function runRawCandidates(
	candidates: readonly RawHandlerContribution[],
	request: Request,
	index = 0,
): Promise<Response | null> {
	const candidate = candidates[index]
	if (!candidate) return null
	const response = await candidate.handle(request)
	if (response !== null) return response
	return runRawCandidates(candidates, request, index + 1)
}

const AUTH_STATUS: Readonly<Record<AuthFailure['code'], number>> = {
	unavailable: 503,
	rejected: 400,
	unauthenticated: 401,
}

const authFailure = (failure: AuthFailure) =>
	new ApiFailure(AUTH_STATUS[failure.code], {
		code: failure.code === 'rejected' ? 'invalid' : failure.code,
		message: failure.message,
		...(failure.key === undefined ? {} : { key: failure.key }),
		...(failure.params === undefined ? {} : { params: failure.params }),
	})

function redirect(location: string, setCookie?: string): Response {
	const headers = new Headers({ location, 'cache-control': 'no-store' })
	if (setCookie !== undefined) headers.set('set-cookie', setCookie)
	// 303: the browser follows with GET, also after the logout form's POST.
	return new Response(null, { status: 303, headers })
}

/** After a logout the browser goes to the provider's logout page when there is one, else home. */
const loggedOut = (logout: Logout) => redirect(logout.providerUrl ?? '/', logout.setCookie)

/** The `logout_token` form field of an OIDC back-channel logout request. */
function logoutTokenOf(body: unknown): string | null {
	if (typeof body !== 'object' || body === null || !('logout_token' in body)) return null
	return typeof body.logout_token === 'string' ? body.logout_token : null
}

/** `{ name, admin? }` of a test login request. */
function testLoginInputOf(body: unknown): { name: string; admin: boolean } | null {
	if (typeof body !== 'object' || body === null || !('name' in body)) return null
	if (typeof body.name !== 'string') return null
	return { name: body.name, admin: 'admin' in body && body.admin === true }
}

function pageOf(query: { page?: string; pageSize?: string }): PageRequest {
	return { page: parseQueryInt(query.page), pageSize: parseQueryInt(query.pageSize) }
}

/** A long poll's `wait` (seconds) and `known` from the query, or null for a plain count. */
function longPollOf(
	query: Readonly<{ wait?: string; known?: string }>,
	viewer: Principal,
	request: Request,
): ActivityWait | null {
	if (query.wait === undefined) return null
	const seconds = Number(query.wait)
	if (!Number.isSafeInteger(seconds) || seconds <= 0) return null
	const known = query.known === undefined ? 0 : Number(query.known)
	return {
		known: Number.isSafeInteger(known) && known >= 0 ? known : 0,
		waitMs: Math.min(seconds * 1000, ACTIVITY_WAIT_MAX_MS),
		signal: request.signal,
		source: viewer.userId ?? `address:${clientAddress(request)}`,
	}
}

const SAFE_INLINE_IMAGES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

function contentDisposition(inline: boolean, filename?: string): string {
	const kind = inline ? 'inline' : 'attachment'
	const clean = filename?.replaceAll(/[\r\n\0/\\]/g, '').trim()
	if (!clean) return kind
	const ascii = clean.replaceAll(/[^\x20-\x7e]|["\\;]/g, '_')
	return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`
}

async function readJsonPayload(request: Request, fallbackEmpty: unknown): Promise<unknown> {
	const text = await request.text()
	if (text.trim() === '') return fallbackEmpty
	try {
		return JSON.parse(text)
	} catch {
		throw new ApiFailure(400, keyed('invalid', 'request.unparsable'))
	}
}

/**
 * Fixed HTTP ingress for the forum. The core owns the domain and its rules; this plugin owns the
 * URLs, resolves who is calling and projects results onto the wire contract. Dynamic extensions
 * never mount routes: they contribute handlers to `registerExtAction`, served under `/ext`.
 */
export class ForumApiPlugin
	extends definePlugin({
		id: 'api',
		inject: ['forum', 'auth', 'ingress'],
		optional: ['accounts'],
		provides: 'api',
	})
	implements ApiService
{
	private readonly extActions = new ExtActionRegistry()
	private readonly extFiles = new ExtFileRegistry()
	private readonly rawHandlers = new Map<string, RawHandlerContribution>()

	/**
	 * Serves an extension's action at `GET|POST /api/forum/ext/:extId/:action`. The ingress resolves
	 * the caller, refuses cross-site writes and guests where login is required, and checks input
	 * and output against the contributed schemas.
	 */
	registerExtAction<Input extends StandardSchemaV1, Output extends StandardSchemaV1>(
		contribution: ExtActionContribution<Input, Output>,
	): () => void {
		return this.extActions.register(contribution)
	}

	/** The registered ext actions as `extId/action`. */
	extActionKeys(): string[] {
		return this.extActions.keys()
	}

	/**
	 * Serves an extension's binary files at `GET /api/forum/ext/:extId/files/:fileId` with strict
	 * `nosniff`, CSP and `Content-Disposition` headers.
	 */
	registerExtFile(contribution: ExtFileContribution): () => void {
		return this.extFiles.register(contribution)
	}

	/** The registered ext file contributor IDs. */
	extFileIds(): string[] {
		return this.extFiles.ids()
	}

	/**
	 * Registers a raw HTTP handler for a fixed protocol scope (`well-known`, `ap`, or `mcp`).
	 */
	registerRawHandler(contribution: RawHandlerContribution): () => void {
		if (this.rawHandlers.has(contribution.id)) {
			throw new Error(`Raw handler "${contribution.id}" is already registered`)
		}
		this.rawHandlers.set(contribution.id, contribution)
		return () => {
			if (this.rawHandlers.get(contribution.id) === contribution) {
				this.rawHandlers.delete(contribution.id)
			}
		}
	}

	/** Resolves the caller's forum Principal from cookies or pluggable request authenticators. */
	async authenticateRequest(
		request: Request,
		requiredScopes: readonly string[] = ['read'],
	): Promise<Principal> {
		return this.resolvePrincipal(request, requiredScopes, false)
	}

	private async resolvePrincipal(
		request: Request,
		requiredScopes: readonly string[],
		failOnUnavailable: boolean,
	): Promise<Principal> {
		if (requiredScopes.includes('write')) this.requireSameOrigin(request)
		const auth = await this.auth.authenticate(request)
		if (
			auth.status === 'forbidden' ||
			(auth.status === 'authenticated' &&
				auth.scopes &&
				!requiredScopes.every((scope) => auth.scopes?.includes(scope)))
		)
			throw new ApiFailure(403, keyed('forbidden', 'permission.denied'))
		if (failOnUnavailable && auth.status === 'unavailable') {
			throw new ApiFailure(503, keyed('unavailable', 'login.unavailable'))
		}
		return auth.status === 'authenticated' ? this.forum.principalOf(auth.userId) : GUEST
	}

	private async runRaw(scope: RawEndpointScope, request: Request): Promise<Response> {
		const candidates = [...this.rawHandlers.values()].filter((entry) => entry.scope === scope)
		const response = await runRawCandidates(candidates, request)
		return response ?? errorResponse(404, keyed('not_found', 'route.not_found'))
	}

	override setup(): ForumApiService {
		const core = this.forum
		const auth = this.auth

		const app = new Hono({ strict: false }).basePath(FORUM_API_PREFIX)

		app.onError((error) => {
			if (error instanceof ApiFailure) return errorResponse(error.status, error.failure)
			if (error instanceof HTTPException && error.status === 400) {
				return errorResponse(400, keyed('invalid', 'request.unparsable'))
			}
			this.ctx.log.error('forum api request failed', { error })
			return errorResponse(500, keyed('internal', 'server.internal'))
		})

		app.notFound(() => errorResponse(404, keyed('not_found', 'route.not_found')))

		app.route(
			'/admin',
			adminRoutes({
				forum: core,
				viewer: (request) => this.viewer(request),
				actor: (request) => this.actor(request),
			}),
		)

		app.get('/ping', (c) =>
			c.json({
				status: 'ok' as const,
				service: 'forum-api' as const,
				time: new Date().toISOString(),
			}),
		)
		app.get('/meta', async (c) => c.json(await this.meta(c.req.raw)))
		app.get('/avatars/:file', (c) => this.serveDefaultAvatar(c.req.raw, c.req.param('file')))
		app.get('/brand/:kind', (c) => this.serveBrandAsset(c.req.raw, c.req.param('kind')))
		app.get('/palette', async (c) => c.json(core.paletteCommandsFor(await this.viewer(c.req.raw))))
		app.get('/community', async (c) =>
			c.json(await core.communityPulse(await this.viewer(c.req.raw))),
		)
		app.get('/activity', validateQuery(schema.activityQuery), async (c) => {
			c.header('cache-control', 'private, no-store')
			const query = c.req.valid('query')
			const viewer = await this.viewer(c.req.raw)
			const list = {
				since: query.since,
				categorySlug: query.category,
				sort: query.sort,
				scope: query.scope,
			}
			const wait = longPollOf(query, viewer, c.req.raw)
			return c.json(
				valueOf(
					wait === null
						? await core.activitySince(viewer, list)
						: await core.awaitActivity(viewer, list, wait),
				),
			)
		})
		app.get('/search', validateQuery(schema.searchQuery), async (c) => {
			const query = c.req.valid('query')
			const viewer = await this.viewer(c.req.raw)
			await this.limit('search', SEARCH_RATE, viewer, c.req.raw)
			return c.json(
				valueOf(
					await core.search(viewer, {
						query: query.q ?? '',
						categoryId: query.categoryId,
						authorId: query.authorId,
						threadsOnly: query.threadsOnly === 'true' || query.threadsOnly === '1',
						...pageOf(query),
					}),
				),
			)
		})

		// Email and password accounts own their checks and error bodies; this only owns the URL.
		app.all('/accounts/*', (c) => {
			const accounts: ForumAccounts | undefined = this.accounts
			return accounts
				? accounts.fetch(c.req.raw)
				: errorResponse(404, keyed('not_found', 'route.not_found'))
		})

		// Auth routes
		app.get('/auth/login', async (c) => {
			const returnTo = new URL(c.req.raw.url).searchParams.get('returnTo')
			const started = await auth.beginLogin(c.req.raw, returnTo)
			if (started.isErr()) throw authFailure(started.error)
			return redirect(started.value.url, started.value.setCookie)
		})
		app.get('/auth/callback', async (c) => {
			const outcome = await auth.completeCallback(c.req.raw)
			if (outcome.isErr()) {
				return redirect(outcome.error.returnTo ?? `/?login=${outcome.error.code}`)
			}
			if (outcome.value.kind === 'reauth') {
				return redirect(outcome.value.returnTo)
			}
			return redirect(outcome.value.returnTo, outcome.value.setCookie)
		})
		app.post('/auth/logout', async (c) => {
			this.requireSameOrigin(c.req.raw)
			return loggedOut(await auth.logout(c.req.raw))
		})
		app.post('/auth/logout-all', async (c) => {
			this.requireSameOrigin(c.req.raw)
			const logout = await auth.logoutEverywhere(c.req.raw)
			if (logout.isErr()) throw authFailure(logout.error)
			return loggedOut(logout.value)
		})
		app.post('/auth/test-login', async (c) => {
			if (!auth.testLoginAvailable()) {
				throw new ApiFailure(404, keyed('not_found', 'route.not_found'))
			}
			const body = await readJsonPayload(c.req.raw, undefined)
			const input = testLoginInputOf(body)
			if (input === null) {
				throw new ApiFailure(400, { code: 'invalid', message: 'name is required' })
			}
			const login = await auth.testLogin(
				c.req.raw.headers.get('x-test-login-token'),
				input,
				c.req.raw.headers.get('user-agent'),
			)
			if (login.isErr()) throw authFailure(login.error)
			return Response.json(
				{ userId: login.value.userId },
				{ headers: { 'cache-control': 'no-store', 'set-cookie': login.value.setCookie } },
			)
		})
		app.post('/auth/backchannel-logout', async (c) => {
			const body = await c.req.parseBody()
			const token = logoutTokenOf(body)
			if (token === null) {
				throw new ApiFailure(400, { code: 'invalid', message: 'logout_token is required' })
			}
			const result = await auth.backchannelLogout(token)
			if (result.isErr()) throw authFailure(result.error)
			return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } })
		})

		// User routes
		app.get('/users/:id', validateQuery(schema.profileQuery), async (c) => {
			const query = c.req.valid('query')
			return c.json(
				valueOf(
					await core.getUserProfile(await this.viewer(c.req.raw), c.req.param('id'), {
						...pageOf(query),
						kind: query.kind,
					}),
				),
			)
		})
		app.patch('/users/:id', validateJson(schema.updateUserBody), async (c) =>
			c.json(
				valueOf(
					await core.updateProfile(
						await this.actor(c.req.raw),
						c.req.param('id'),
						c.req.valid('json'),
					),
				),
			),
		)
		app.get('/users/:id/roles', async (c) =>
			c.json(valueOf(await core.userRoles(await this.viewer(c.req.raw), c.req.param('id')))),
		)
		app.put('/users/:id/roles/:role', validateJson(schema.assignRoleBody), async (c) => {
			const body = c.req.valid('json')
			return noContent(
				await core.assignRole(
					await this.actor(c.req.raw),
					c.req.param('id'),
					c.req.param('role'),
					body.expiresAt ?? null,
					body.categoryId ?? null,
				),
			)
		})
		app.delete('/users/:id/roles/:role', validateQuery(schema.unassignRoleQuery), async (c) => {
			const query = c.req.valid('query')
			return noContent(
				await core.unassignRole(
					await this.actor(c.req.raw),
					c.req.param('id'),
					c.req.param('role'),
					query.categoryId ?? null,
				),
			)
		})

		// Category routes
		app.get('/categories', async (c) =>
			c.json({ items: await core.listCategories(await this.viewer(c.req.raw)) }),
		)
		app.post('/categories', validateJson(schema.createCategoryBody), async (c) =>
			c.json(
				valueOf(await core.createCategory(await this.actor(c.req.raw), c.req.valid('json'))),
				201,
			),
		)
		app.get('/categories/:category/threads', validateQuery(schema.paging), async (c) =>
			c.json(
				valueOf(
					await core.listThreads(
						await this.viewer(c.req.raw),
						c.req.param('category'),
						pageOf(c.req.valid('query')),
					),
				),
			),
		)
		app.patch('/categories/:category', validateJson(schema.updateCategoryBody), async (c) =>
			c.json(
				valueOf(
					await core.updateCategory(
						await this.actor(c.req.raw),
						c.req.param('category'),
						c.req.valid('json'),
					),
				),
			),
		)
		app.delete('/categories/:category', async (c) =>
			noContent(await core.deleteCategory(await this.actor(c.req.raw), c.req.param('category'))),
		)

		// Thread routes
		app.get('/threads', validateQuery(schema.recentThreadsQuery), async (c) => {
			const query = c.req.valid('query')
			return c.json(
				await core.listRecentThreads(await this.viewer(c.req.raw), pageOf(query), {
					sort: query.sort,
					scope: query.scope,
				}),
			)
		})
		app.post('/threads', validateJson(schema.createThreadBody), async (c) =>
			c.json(
				valueOf(await core.createThread(await this.actor(c.req.raw), c.req.valid('json'))),
				201,
			),
		)
		app.get('/threads/:id', validateQuery(schema.threadQuery), async (c) => {
			const query = c.req.valid('query')
			return c.json(
				valueOf(
					await core.getThread(await this.viewer(c.req.raw), c.req.param('id'), {
						...pageOf(query),
						expandFloor: parseQueryInt(query.expand),
					}),
				),
			)
		})
		app.get('/threads/:id/activity', validateQuery(schema.threadActivityQuery), async (c) => {
			c.header('cache-control', 'private, no-store')
			const query = c.req.valid('query')
			const viewer = await this.viewer(c.req.raw)
			const wait = longPollOf(query, viewer, c.req.raw)
			return c.json(
				valueOf(
					wait === null
						? await core.threadActivitySince(viewer, c.req.param('id'), query.since)
						: await core.awaitThreadActivity(viewer, c.req.param('id'), query.since, wait),
				),
			)
		})
		app.get('/threads/:id/floors/:floor', validateQuery(schema.paging), async (c) =>
			c.json(
				valueOf(
					await core.locateFloor(
						await this.viewer(c.req.raw),
						c.req.param('id'),
						parseQueryInt(c.req.param('floor')) ?? 0,
						pageOf(c.req.valid('query')),
					),
				),
			),
		)
		app.patch('/threads/:id', validateJson(schema.updateThreadBody), async (c) =>
			c.json(
				valueOf(
					await core.updateThread(
						await this.actor(c.req.raw),
						c.req.param('id'),
						c.req.valid('json'),
					),
				),
			),
		)
		app.delete('/threads/:id', async (c) =>
			noContent(await core.deleteThread(await this.actor(c.req.raw), c.req.param('id'))),
		)
		app.post('/threads/:id/posts', validateJson(schema.createPostBody), async (c) => {
			const body = c.req.valid('json')
			return c.json(
				valueOf(
					await core.createPost(await this.actor(c.req.raw), {
						threadId: c.req.param('id'),
						body: body.body,
						parentId: body.parentId,
					}),
				),
				201,
			)
		})

		// Post routes
		app.get('/posts/:id/location', async (c) => {
			const located = valueOf(
				await core.locatePost(await this.viewer(c.req.raw), c.req.param('id')),
			)
			return c.json({ threadRef: located.threadRef, postNumber: located.postNumber })
		})
		app.get('/posts/:id/replies', validateQuery(schema.paging), async (c) =>
			c.json(
				valueOf(
					await core.listReplies(
						await this.viewer(c.req.raw),
						c.req.param('id'),
						pageOf(c.req.valid('query')),
					),
				),
			),
		)
		app.get('/posts/:id/history', async (c) =>
			c.json(valueOf(await core.getPostHistory(await this.viewer(c.req.raw), c.req.param('id')))),
		)
		app.put('/posts/:id/history/:revision', validateJson(schema.postVersionBody), async (c) =>
			noContent(
				await core.hidePostVersion(
					await this.actor(c.req.raw),
					c.req.param('id'),
					c.req.param('revision'),
					c.req.valid('json').hidden,
				),
			),
		)
		app.patch('/posts/:id', validateJson(schema.updatePostBody), async (c) =>
			c.json(
				valueOf(
					await core.updatePost(
						await this.actor(c.req.raw),
						c.req.param('id'),
						c.req.valid('json'),
					),
				),
			),
		)
		app.delete('/posts/:id', async (c) =>
			noContent(await core.deletePost(await this.actor(c.req.raw), c.req.param('id'))),
		)
		app.post('/preview', validateJson(schema.postBody), async (c) => {
			const principal = await this.actor(c.req.raw)
			if (principal.userId === null) {
				throw new ApiFailure(401, keyed('unauthenticated', 'auth.required'))
			}
			await this.limit('preview', PREVIEW_RATE, principal, c.req.raw)
			return c.json(valueOf(core.previewBody(c.req.valid('json').body)))
		})

		// Ext routes
		app.get('/ext/:extId/files/:fileId', (c) =>
			this.serveExtFile(c.req.raw, {
				extId: c.req.param('extId'),
				fileId: c.req.param('fileId'),
			}),
		)
		app.get('/ext/:extId/:action', (c) =>
			this.runExtAction(
				'GET',
				c.req.raw,
				{ extId: c.req.param('extId'), action: c.req.param('action') },
				c.req.query(),
			),
		)
		app.post('/ext/:extId/:action', async (c) =>
			this.runExtAction(
				'POST',
				c.req.raw,
				{ extId: c.req.param('extId'), action: c.req.param('action') },
				await readJsonPayload(c.req.raw, {}),
			),
		)

		// MCP raw protocol endpoint
		app.all('/mcp', (c) => this.runRaw('mcp', c.req.raw))

		this.ctx.onDispose(this.ingress.mount('forum', app))
		this.ctx.onDispose(
			this.ingress.mount('well-known', { fetch: (req) => this.runRaw('well-known', req) }),
		)
		this.ctx.onDispose(
			this.ingress.mount('nodeinfo', { fetch: (req) => this.runRaw('well-known', req) }),
		)
		this.ctx.onDispose(this.ingress.mount('ap', { fetch: (req) => this.runRaw('ap', req) }))

		return {
			registerExtAction: this.registerExtAction.bind(this),
			extActionKeys: this.extActionKeys.bind(this),
			registerExtFile: this.registerExtFile.bind(this),
			extFileIds: this.extFileIds.bind(this),
			registerRawHandler: this.registerRawHandler.bind(this),
			authenticateRequest: this.authenticateRequest.bind(this),
		}
	}

	private async serveExtFile(
		request: Request,
		params: { extId: string; fileId: string },
	): Promise<Response> {
		const found = this.extFiles.find(params.extId)
		if (!found) throw new ApiFailure(404, keyed('not_found', 'route.not_found'))
		const principal = await this.viewer(request)
		const result = await found.read({
			principal,
			fileId: params.fileId,
			ifNoneMatch: request.headers.get('if-none-match'),
		})
		if (!this.extFiles.holds(found)) {
			throw new ApiFailure(404, keyed('not_found', 'route.not_found'))
		}
		const payload = valueOf(result)
		if (payload === 'not_modified') {
			return new Response(null, { status: 304 })
		}
		const inline = SAFE_INLINE_IMAGES.has(payload.contentType)
		const headers = new Headers({
			'content-type': payload.contentType,
			'content-disposition': contentDisposition(inline, payload.filename),
			'x-content-type-options': 'nosniff',
			'content-security-policy':
				"default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
			'cache-control': payload.immutable
				? 'public, max-age=31536000, immutable'
				: 'private, max-age=0, must-revalidate',
		})
		if (payload.etag) headers.set('etag', payload.etag)
		if (payload.size !== undefined) headers.set('content-length', String(payload.size))
		return new Response(payload.body, { status: 200, headers })
	}

	/**
	 * A brand image uploaded in admin. URLs carry `?v=<content version>`, so a versioned request is
	 * cached for good; SVG runs under a sandboxing CSP like ext files.
	 */
	private async serveBrandAsset(request: Request, kind: string): Promise<Response> {
		if (!isBrandAssetKind(kind)) throw new ApiFailure(404, keyed('not_found', 'route.not_found'))
		const asset = await this.forum.brandAsset(kind)
		if (!asset) throw new ApiFailure(404, keyed('not_found', 'route.not_found'))
		const etag = `"${asset.version}"`
		const versioned = new URL(request.url).searchParams.get('v') === asset.version
		const headers = new Headers({
			etag,
			'x-content-type-options': 'nosniff',
			'content-security-policy':
				"default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
			'cache-control': versioned
				? 'public, max-age=31536000, immutable'
				: 'public, max-age=300, must-revalidate',
		})
		if (request.headers.get('if-none-match') === etag)
			return new Response(null, { status: 304, headers })
		headers.set('content-type', asset.type)
		headers.set('content-length', String(asset.bytes.byteLength))
		return new Response(asset.bytes, { status: 200, headers })
	}

	/** The default avatar `<user ID>.png`. It is drawn once and never changes, so it is cached for good. */
	private async serveDefaultAvatar(request: Request, file: string): Promise<Response> {
		const userId = /^(.+)\.png$/.exec(file)?.[1]
		if (userId === undefined) {
			throw new ApiFailure(404, keyed('not_found', 'entity.not_found', { entity: 'file' }))
		}
		await this.limit('avatar', AVATAR_RATE, GUEST, request)
		const png = await this.forum.defaultAvatar(userId)
		if (!png) throw new ApiFailure(404, keyed('not_found', 'entity.not_found', { entity: 'file' }))
		return new Response(png, {
			headers: {
				'content-type': 'image/png',
				'content-length': String(png.byteLength),
				'x-content-type-options': 'nosniff',
				'cache-control': 'public, max-age=31536000, immutable',
			},
		})
	}

	private async runExtAction(
		method: ExtActionMethod,
		request: Request,
		params: { extId: string; action: string },
		raw: unknown,
	): Promise<Response> {
		const found = this.extActions.find(params.extId, params.action)
		if (!found) throw new ApiFailure(404, keyed('not_found', 'route.not_found'))
		if (found.method !== method) {
			throw new ApiFailure(405, keyed('invalid', 'request.method'))
		}
		const principal = await (found.scopes
			? this.authenticateRequest(request, [method === 'POST' ? 'write' : 'read', ...found.scopes])
			: method === 'POST'
				? this.actor(request)
				: this.viewer(request))
		if (found.login && principal.userId === null) {
			throw new ApiFailure(401, keyed('unauthenticated', 'auth.required'))
		}
		if (found.rate) {
			const { limit, windowSeconds, bucket = 'actions' } = found.rate
			await this.limit(
				`ext:${params.extId}/${params.action}`,
				{ limit, windowSeconds, bucket },
				principal,
				request,
			)
		}
		const checkedInput = await found.input['~standard'].validate(raw ?? {})
		if (checkedInput.issues) {
			throw new ApiFailure(422, keyed('invalid', 'request.invalid'))
		}
		const result = await found.handle({
			principal,
			input: checkedInput.value,
			signal: request.signal,
		})
		// Stopped or replaced while it ran: its answer is no longer this endpoint's.
		if (!this.extActions.holds(found)) {
			throw new ApiFailure(404, keyed('not_found', 'route.not_found'))
		}
		const checkedOutput = await found.output['~standard'].validate(structuredClone(valueOf(result)))
		if (checkedOutput.issues) {
			throw new Error(`Ext action "${params.extId}/${params.action}" broke its output schema`)
		}
		return Response.json(checkedOutput.value, { headers: { 'cache-control': 'no-store' } })
	}

	/** Counts one call against the caller's account, or a guest's address; 429 past the limit. */
	private async limit(
		key: string,
		rate: Readonly<{ limit: number; windowSeconds: number; bucket: RateBucket }>,
		principal: Principal,
		request: Request,
	): Promise<void> {
		const who = rateSubject(principal) ?? `address:${clientAddress(request)}`
		const decision = await this.ctx.rates.consume(
			// The limit is part of the key, so a changed one starts a fresh count.
			`${key}:${rate.limit}-per-${rate.windowSeconds}s:${who}`,
			rate.limit,
			rate.windowSeconds * 1000,
		)
		if (decision.allowed) return
		const seconds = Math.max(1, Math.ceil(decision.retryAfterMs / 1000))
		throw new ApiFailure(
			429,
			keyed('rate_limited', 'rate.limited', { bucket: rate.bucket, seconds }),
		)
	}

	private async meta(request: Request): Promise<MetaDto> {
		const core = this.forum
		const auth = this.auth
		const principal = await this.viewer(request)
		const [user, stream, following, ghostUserId] = await Promise.all([
			principal.userId === null
				? null
				: core.getUser(principal.userId, principal).then((found) => found.unwrapOr(null)),
			core.streamFor(principal),
			core.followingOf(principal),
			core.findGhostId(),
		])
		return {
			viewer: {
				user,
				roles: [...principal.roles],
				permissions: core.permissionsOf(principal),
				can: {
					manageCategories: core.can(principal, 'category.manage'),
					manageRoles: core.can(principal, 'roles.manage'),
					postNote: stream?.canPost ?? false,
				},
				following,
			},
			auth: {
				loginAvailable: auth.loginAvailable() || auth.passwordLoginAvailable(),
				provider: auth.loginAvailable(),
				providerLabel: auth.providerLabel(),
				...(auth.providerLabelI18n() === undefined
					? {}
					: { providerLabelI18n: auth.providerLabelI18n() }),
				password: auth.passwordLoginAvailable(),
			},
			search: { available: core.searchAvailable() },
			limits: {
				categoryNameMax: LIMITS.categoryNameMax,
				threadTitleMax: LIMITS.threadTitleMax,
				postBodyMax: LIMITS.postBodyMax,
				noteBodyMax: core.noteBodyMax(),
				displayNameMax: LIMITS.displayNameMax,
				handleMax: LIMITS.handleMax,
			},
			content: { format: core.contentFormat() },
			stream: stream?.category ?? null,
			roleList: core.roleList(),
			ghostUserId,
			uiSlots: core.uiSlots(),
			extensions: core.runningExtensions(),
			replacements: core.replacements(),
			site: core.site(),
			footer: core.footer(),
		}
	}

	/**
	 * Who a read acts as. A session that cannot be checked right now reads as a guest, so public
	 * pages stay up while the session store is down.
	 */
	private async viewer(request: Request): Promise<Principal> {
		return this.authenticateRequest(request)
	}

	/**
	 * Who a write acts as. Refuses cross-site browser requests, and answers 503 rather than
	 * "not logged in" when the request has a session that cannot be checked.
	 */
	private async actor(request: Request): Promise<Principal> {
		return this.resolvePrincipal(request, ['write'], true)
	}

	private requireSameOrigin(request: Request): void {
		if (!this.auth.allowsOrigin(request)) {
			throw new ApiFailure(403, keyed('forbidden', 'request.cross_site'))
		}
	}
}

export type ForumApiService = Pick<
	ForumApiPlugin,
	| 'registerExtAction'
	| 'extActionKeys'
	| 'registerExtFile'
	| 'extFileIds'
	| 'registerRawHandler'
	| 'authenticateRequest'
>

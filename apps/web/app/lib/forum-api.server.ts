// In-process client for the forum API (mounted on Hono in the same Node process). Loaders and
// actions call it directly without an HTTP hop.
import type {
	AdminBrandAssetDto,
	AdminCategoryDto,
	AdminCategoryMemberDto,
	AdminRoleMemberDto,
	AdminRolesDto,
	AdminUserPageDto,
	AdminUserPermissionsDto,
	ApiError,
	CategoryDto,
	CategoryThreadsDto,
	CommunityDto,
	FloorLocationDto,
	MetaDto,
	ModerationLogPageDto,
	ModerationQueuePageDto,
	ModerationQueueStatus,
	ModerationReportDto,
	NotificationPageDto,
	PageDto,
	PostDto,
	RecentThreadsDto,
	SearchPageDto,
	SearchRequest,
	ThreadDetailDto,
	ThreadDto,
	ThreadKind,
	UserDto,
	UserProfileDto,
	ViewerCategoryDto,
} from '@pluxum/domain'
import { t } from '@lingui/core/macro'
import { data } from 'react-router'

import type { feedQuery } from './home'
import type { ConversationDetail, ConversationList } from './messages'
import type { TagOrder, TagPageDto } from './tags'
import type { CollectionPageDto } from './collections'
import { apiErrorText } from './api-errors'
import { localizeBody } from './notices'
import { i18nFromRequest } from './i18n.server'

const IN_PROCESS_API_FETCH = Symbol.for('pluxum.web.inProcessApiFetch')

export type InProcessApiFetch = (request: Request) => Promise<Response>

/** Binds the single-process Hono fetch dispatcher used by SSR loaders and actions. */
export function setInProcessApiFetch(fn: InProcessApiFetch): void {
	Reflect.set(globalThis, IN_PROCESS_API_FETCH, fn)
}

function dispatchApiRequest(targetRequest: Request): Promise<Response> {
	const bound: unknown = Reflect.get(globalThis, IN_PROCESS_API_FETCH)
	if (typeof bound === 'function') {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- bound by setInProcessApiFetch at server startup
		return (bound as InProcessApiFetch)(targetRequest)
	}
	return fetch(targetRequest)
}

function resolveApiUrl(request: Request, path: string): URL {
	const base =
		request.url.startsWith('http://') || request.url.startsWith('https://')
			? request.url
			: 'http://pluxum.internal'
	return new URL(path, base)
}

export type ApiResult<T> =
	| Readonly<{ ok: true; value: T }>
	| Readonly<{ ok: false; status: number; error: ApiError }>

/** The failure when the API cannot be reached or answers nonsense, worded in the visitor's language. */
async function unavailableOf(request: Request): Promise<ApiError> {
	return { code: 'internal', message: t(await i18nFromRequest(request))`论坛服务暂时不可用` }
}

const ERROR_CODES = [
	'invalid',
	'unauthenticated',
	'forbidden',
	'not_found',
	'conflict',
	'unavailable',
	'rate_limited',
	'internal',
] as const satisfies ReadonlyArray<ApiError['code']>

/** The error's parameters when it sent any: only strings and numbers are kept. */
function paramsOf(value: unknown): Record<string, string | number> | undefined {
	if (typeof value !== 'object' || value === null) return undefined
	const out: Record<string, string | number> = {}
	for (const [name, entry] of Object.entries(value)) {
		if (typeof entry === 'string' || typeof entry === 'number') out[name] = entry
	}
	return out
}

/** The API's own error, or null when the body is not one. Its text is already in the visitor's language. */
async function apiErrorOf(request: Request, body: unknown): Promise<ApiError | null> {
	if (typeof body !== 'object' || body === null || !('error' in body)) return null
	const error: unknown = body.error
	if (typeof error !== 'object' || error === null) return null
	if (!('message' in error) || typeof error.message !== 'string') return null
	const reported: unknown = 'code' in error ? error.code : undefined
	// An unknown code only loses its specific handling; the message is still the API's own.
	const code = ERROR_CODES.find((known) => known === reported) ?? 'internal'
	const key: unknown = 'key' in error ? error.key : undefined
	const params = paramsOf('params' in error ? error.params : undefined)
	const message = apiErrorText(await i18nFromRequest(request), {
		key: typeof key === 'string' ? key : undefined,
		params,
		message: error.message,
	})
	return { code, message }
}

function parseJson(raw: string): unknown {
	try {
		return raw === '' ? null : JSON.parse(raw)
	} catch {
		return null
	}
}

export type CallInit = Readonly<{ method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown }>

type DispatchResult =
	| Readonly<{ ok: true; response: Response; raw: string; body: unknown }>
	| Readonly<{ ok: false; status: number; error: ApiError }>

async function dispatchJson(
	request: Request,
	path: string,
	options: Readonly<{
		method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
		body?: unknown
		forwardHeaders: readonly string[]
	}>,
): Promise<DispatchResult> {
	const headers = new Headers({ accept: 'application/json' })
	for (const name of options.forwardHeaders) {
		const value = request.headers.get(name)
		if (value !== null) headers.set(name, value)
	}
	if (options.body !== undefined) headers.set('content-type', 'application/json')
	let response: Response
	try {
		response = await dispatchApiRequest(
			new Request(resolveApiUrl(request, path), {
				method: options.method,
				headers,
				body: options.body === undefined ? undefined : JSON.stringify(options.body),
				signal: request.signal,
			}),
		)
	} catch (error) {
		if (request.signal.aborted) throw error
		return { ok: false, status: 502, error: await unavailableOf(request) }
	}
	// 204 (a delete) has no body; it reads as null.
	const raw = await response.text().catch(() => '')
	const body: unknown = parseJson(raw)
	if (!response.ok) {
		return {
			ok: false,
			status: response.status,
			error: (await apiErrorOf(request, body)) ?? (await unavailableOf(request)),
		}
	}
	return { ok: true, response, raw, body }
}

/**
 * One API call on behalf of the incoming page request. Expected failures come back as values so
 * that loaders can turn them into a status page and actions into a form message.
 */
export async function call<T>(
	request: Request,
	path: string,
	init: CallInit = {},
): Promise<ApiResult<T>> {
	// The visitor's session travels with the call, and so does the browser's Origin: forum-api
	// refuses writes that a page on another site made the browser send.
	const dispatched = await dispatchJson(request, `/api/forum${path}`, {
		method: init.method ?? 'GET',
		body: init.body,
		forwardHeaders: ['cookie', 'origin'],
	})
	if (!dispatched.ok) return dispatched
	// Notification titles and stand-in users arrive as keys: word them in the visitor's language.
	if (
		dispatched.body !== null &&
		(dispatched.raw.includes('"titleKey"') || dispatched.raw.includes('"placeholder"'))
	) {
		localizeBody(await i18nFromRequest(request), dispatched.body)
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- forum-api validates every success response against the schema these DTO types mirror; this is the one place that trust is stated.
	return { ok: true, value: dispatched.body as T }
}

export type AccountOptions = Readonly<{
	registration: boolean
	reset: boolean
	passwordMin: number
}>

/**
 * One call to Pluxum Accounts (`/api/forum/accounts/*`) for a sign-in form. Like `call`, plus the
 * session cookie it hands out, and the visitor's address and browser for its rate limits and
 * session list.
 */
export async function accountsCall<T>(
	request: Request,
	path: string,
	body?: unknown,
): Promise<Readonly<{ result: ApiResult<T>; setCookie: string | null }>> {
	const dispatched = await dispatchJson(request, `/api/forum/accounts${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		body,
		forwardHeaders: ['cookie', 'origin', 'user-agent', 'x-forwarded-for'],
	})
	if (!dispatched.ok) return { result: dispatched, setCookie: null }
	const setCookies = dispatched.response.headers.getSetCookie()
	return {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the accounts plugin answers these shapes; see plugins/auth/src/accounts.
		result: { ok: true, value: dispatched.body as T },
		setCookie: setCookies[0] ?? dispatched.response.headers.get('set-cookie'),
	}
}

/** For loaders: the value, or the API's failure as a route error response with the same status. */
export function orThrow<T>(result: ApiResult<T>): T {
	if (!result.ok) throw data(result.error.message, { status: result.status })
	return result.value
}

function hasForumSessionCookie(request: Request): boolean {
	return (request.headers.get('cookie') ?? '')
		.split(';')
		.some((part) => /^(?:__Host-)?forum_session=/.test(part.trim()))
}

function withQuery(
	path: string,
	entries: Readonly<Record<string, string | number | boolean | undefined>>,
): string {
	const params = new URLSearchParams()
	for (const [key, value] of Object.entries(entries)) {
		if (value !== undefined && value !== false) params.set(key, String(value))
	}
	const qs = params.toString()
	return qs === '' ? path : `${path}?${qs}`
}

const pageIfAfterFirst = (page: number | undefined): number | undefined =>
	page !== undefined && page > 1 ? page : undefined

/** The 1-based page search parameter of a page URL; anything malformed is page 1. */
export function pageParam(request: Request, param = 'page'): number {
	const raw = new URL(request.url).searchParams.get(param) ?? ''
	return /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : 1
}

/** Builds the `/search?...` API path from a `SearchRequest`. */
export function buildSearchApiPath(query: SearchRequest): string {
	return withQuery('/search', {
		q: query.query,
		categoryId: query.categoryId || undefined,
		authorId: query.authorId || undefined,
		threadsOnly: query.threadsOnly === true,
		page: pageIfAfterFirst(query.page),
		pageSize: query.pageSize,
	})
}

export type NotificationsQuery = Readonly<{
	page?: number
	pageSize?: number
	unreadOnly?: boolean
}>

/** Builds the `/ext/forum-notifications/list?...` API path from a `NotificationsQuery`. */
export function buildNotificationsApiPath(query: NotificationsQuery = {}): string {
	return withQuery('/ext/forum-notifications/list', {
		unreadOnly: query.unreadOnly === true,
		page: pageIfAfterFirst(query.page),
		pageSize: query.pageSize,
	})
}

export type ModerationQueueQuery = Readonly<{
	status?: ModerationQueueStatus
	page?: number
	pageSize?: number
}>

/** Builds the `/ext/forum-moderation/queue?...` API path from a `ModerationQueueQuery`. */
export function buildModerationQueueApiPath(query: ModerationQueueQuery = {}): string {
	return withQuery('/ext/forum-moderation/queue', {
		status: query.status !== undefined && query.status !== 'open' ? query.status : undefined,
		page: pageIfAfterFirst(query.page),
		pageSize: query.pageSize,
	})
}

export type ModerationLogsQuery = Readonly<{
	page?: number
	pageSize?: number
}>

/** Builds the `/ext/forum-moderation/logs?...` API path from a `ModerationLogsQuery`. */
export function buildModerationLogsApiPath(query: ModerationLogsQuery = {}): string {
	return withQuery('/ext/forum-moderation/logs', {
		page: pageIfAfterFirst(query.page),
		pageSize: query.pageSize,
	})
}

export const forumApi = {
	meta: (request: Request) => call<MetaDto>(request, '/meta'),
	categories: async (request: Request): Promise<ApiResult<{ items: ViewerCategoryDto[] }>> => {
		const fetched = await call<{ items: ViewerCategoryDto[] }>(request, '/categories')
		if (!fetched.ok) return fetched
		return {
			ok: true,
			value: { items: fetched.value.items.filter((item) => item.kind !== 'stream') },
		}
	},
	community: (request: Request) => call<CommunityDto>(request, '/community'),
	search: (request: Request, query: SearchRequest) =>
		call<SearchPageDto>(request, buildSearchApiPath(query)),
	notifications: (request: Request, query: NotificationsQuery = {}) =>
		call<NotificationPageDto>(request, buildNotificationsApiPath(query)),
	unreadNotificationsCount: async (
		request: Request,
	): Promise<ApiResult<Readonly<{ count: number }>>> => {
		if (!hasForumSessionCookie(request)) return { ok: true, value: { count: 0 } }
		return call<Readonly<{ count: number }>>(request, '/ext/forum-notifications/unread-count')
	},
	markNotificationRead: (request: Request, id: string) =>
		call<Readonly<{ id: string; read: true; readAt: string; unreadCount: number }>>(
			request,
			'/ext/forum-notifications/mark-read',
			{
				method: 'POST',
				body: { id },
			},
		),
	markAllNotificationsRead: (request: Request) =>
		call<Readonly<{ marked: number; unreadCount: 0 }>>(
			request,
			'/ext/forum-notifications/mark-all-read',
			{
				method: 'POST',
				body: {},
			},
		),
	moderationQueue: (request: Request, query: ModerationQueueQuery = {}) =>
		call<ModerationQueuePageDto>(request, buildModerationQueueApiPath(query)),
	moderationLogs: (request: Request, query: ModerationLogsQuery = {}) =>
		call<ModerationLogPageDto>(request, buildModerationLogsApiPath(query)),
	resolveReport: (
		request: Request,
		body: Readonly<{
			reportId: string
			decision: 'resolved' | 'dismissed'
			deleteTarget?: boolean
			note?: string
		}>,
	) =>
		call<ModerationReportDto>(request, '/ext/forum-moderation/resolve', {
			method: 'POST',
			body,
		}),
	createCategory: (
		request: Request,
		body: Readonly<{ name: string; slug?: string; description?: string }>,
	) => call<CategoryDto>(request, '/categories', { method: 'POST', body }),
	recentThreads: (
		request: Request,
		page = 1,
		pageSize = 12,
		query: ReturnType<typeof feedQuery> = { sort: 'active', scope: 'all' },
	) =>
		call<RecentThreadsDto>(
			request,
			`/threads?page=${page}&pageSize=${pageSize}&sort=${query.sort}&scope=${query.scope}`,
		),
	categoryThreads: (request: Request, slug: string, page = 1) =>
		call<CategoryThreadsDto>(
			request,
			withQuery(`/categories/${encodeURIComponent(slug)}/threads`, {
				page: pageIfAfterFirst(page),
			}),
		),
	/** `expand`: a top-level floor on the page whose replies are all wanted. */
	thread: (request: Request, id: string, page = 1, expand?: number) =>
		call<ThreadDetailDto>(
			request,
			withQuery(`/threads/${encodeURIComponent(id)}`, { page: pageIfAfterFirst(page), expand }),
		),
	floorLocation: (request: Request, threadRef: string, floor: number) =>
		call<FloorLocationDto>(
			request,
			`/threads/${encodeURIComponent(threadRef)}/floors/${encodeURIComponent(String(floor))}`,
		),
	replies: (request: Request, postId: string, page = 1, pageSize = 50) =>
		call<PageDto<PostDto>>(
			request,
			`/posts/${encodeURIComponent(postId)}/replies?page=${page}&pageSize=${pageSize}`,
		),
	createThread: (
		request: Request,
		body: Readonly<{ categoryId: string; title: string; body: string; anonymous?: boolean }>,
	) => call<ThreadDto>(request, '/threads', { method: 'POST', body }),
	/** `parentId`: the post answered, for a reply inside a floor. */
	createPost: (request: Request, threadId: string, body: string, parentId?: string) =>
		call<PostDto>(request, `/threads/${encodeURIComponent(threadId)}/posts`, {
			method: 'POST',
			body: parentId === undefined ? { body } : { body, parentId },
		}),
	updateThread: (
		request: Request,
		id: string,
		body: Readonly<{ title?: string; pinned?: boolean; locked?: boolean; categoryId?: string }>,
	) =>
		call<ThreadDto>(request, `/threads/${encodeURIComponent(id)}`, {
			method: 'PATCH',
			body,
		}),
	deleteThread: (request: Request, id: string) =>
		call<null>(request, `/threads/${encodeURIComponent(id)}`, {
			method: 'DELETE',
		}),
	postLocation: (request: Request, id: string) =>
		call<Readonly<{ threadRef: string; postNumber: number }>>(
			request,
			`/posts/${encodeURIComponent(id)}/location`,
		),
	updatePost: (request: Request, id: string, body: string) =>
		call<PostDto>(request, `/posts/${encodeURIComponent(id)}`, {
			method: 'PATCH',
			body: { body },
		}),
	deletePost: (request: Request, id: string) =>
		call<null>(request, `/posts/${encodeURIComponent(id)}`, {
			method: 'DELETE',
		}),
	userProfile: (request: Request, id: string, page = 1, kind: ThreadKind = 'topic') =>
		call<UserProfileDto>(
			request,
			withQuery(`/users/${encodeURIComponent(id)}`, {
				page: pageIfAfterFirst(page),
				kind: kind === 'note' ? 'note' : undefined,
			}),
		),
	updateProfile: (
		request: Request,
		id: string,
		body: Readonly<{ displayName?: string; handle?: string }>,
	) =>
		call<UserDto>(request, `/users/${encodeURIComponent(id)}`, {
			method: 'PATCH',
			body,
		}),
	/** One page of a collection (Pluxum Collections); 404 while stopped, unknown or private. */
	collection: (request: Request, id: string, page: number) =>
		call<CollectionPageDto>(
			request,
			withQuery('/ext/forum-collections/get', { id, page: pageIfAfterFirst(page) }),
		),
	/** One page of a topic (Pluxum Tags); 404 while the plugin is stopped or the topic is unknown. */
	tagThreads: (request: Request, name: string, order: TagOrder, page: number) =>
		call<TagPageDto>(
			request,
			withQuery('/ext/forum-tags/threads', {
				name,
				order: order !== 'active' ? order : undefined,
				page: pageIfAfterFirst(page),
			}),
		),
	/** The signed-in member's conversations (Pluxum Messages). */
	conversations: (request: Request) => call<ConversationList>(request, '/ext/forum-messages/list'),
	conversation: (request: Request, id: string) =>
		call<ConversationDetail>(request, `/ext/forum-messages/get?id=${encodeURIComponent(id)}`),
	extAction: (request: Request, extId: string, action: string, body: unknown) =>
		call<unknown>(request, `/ext/${encodeURIComponent(extId)}/${encodeURIComponent(action)}`, {
			method: 'POST',
			body,
		}),
	// /admin: reads only. Changes are sent from the browser (lib/admin.ts).
	adminBrand: (request: Request) => call<AdminBrandAssetDto[]>(request, '/admin/brand'),
	adminCategories: (request: Request) => call<AdminCategoryDto[]>(request, '/admin/categories'),
	adminCategoryMembers: (request: Request, id: string) =>
		call<AdminCategoryMemberDto[]>(request, `/admin/categories/${encodeURIComponent(id)}/members`),
	adminUsers: (
		request: Request,
		filter: Readonly<{ query: string; roleId: string; page: number }>,
	) =>
		call<AdminUserPageDto>(
			request,
			withQuery('/admin/users', {
				query: filter.query || undefined,
				roleId: filter.roleId || undefined,
				page: pageIfAfterFirst(filter.page),
			}),
		),
	adminUserPermissions: (request: Request, id: string) =>
		call<AdminUserPermissionsDto>(request, `/admin/users/${encodeURIComponent(id)}/permissions`),
	adminRoles: (request: Request) => call<AdminRolesDto>(request, '/admin/roles'),
	adminRoleMembers: (request: Request, roleId: string) =>
		call<AdminRoleMemberDto[]>(request, `/admin/roles/${encodeURIComponent(roleId)}/members`),
}

/** A text form field; a missing or file value reads as empty. */
export function textField(form: FormData, name: string): string {
	const value = form.get(name)
	return typeof value === 'string' ? value : ''
}

// TanStack Query, on trial for the requests plugin components make themselves (settings, follow
// state, hover previews). Page data stays with the route loaders.

import type { I18n } from '@lingui/core'
import { t as tm } from '@lingui/core/macro'
import { isRecord } from '@pluxum/domain'
import { QueryClient } from '@tanstack/react-query'

import { apiErrorTextOfBody } from './api-errors'

export function createQueryClient(): QueryClient {
	return new QueryClient({
		defaultOptions: {
			queries: {
				// Settings and states change only when this visitor changes them, through a mutation
				// that writes the answer back; re-reading on every focus would only add requests.
				staleTime: 60_000,
				refetchOnWindowFocus: false,
				retry: 1,
			},
		},
	})
}

/**
 * Fetches JSON from the forum API; throws on a failed request, so Query keeps no answer. The
 * shape is the caller's to check where it is not the API's own DTO.
 */
export async function getForumJson<T = unknown>(path: string, signal?: AbortSignal): Promise<T> {
	const response = await fetch(`/api/forum${path}`, {
		headers: { accept: 'application/json' },
		signal,
	})
	if (!response.ok) throw new Error(`${response.status} ${path}`)
	const body: T = await response.json()
	return body
}

export type PostForumOptions = Readonly<{
	i18n?: I18n
	signal?: AbortSignal
	keepalive?: boolean
	fallbackError?: string
}>

/**
 * POSTs JSON to `/api/forum${path}` (same-origin) and returns the parsed JSON body.
 * Throws an `Error` carrying the localized API error message on non-OK or network failure.
 */
export async function postForumJson<T = unknown>(
	path: string,
	payload: unknown = {},
	options: PostForumOptions = {},
): Promise<T> {
	let response: Response
	try {
		response = await fetch(`/api/forum${path}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify(payload),
			signal: options.signal,
			...(options.keepalive ? { keepalive: true } : {}),
		})
	} catch {
		throw new Error(options.i18n ? tm(options.i18n)`网络错误，请重试` : `Network error ${path}`)
	}
	const body: unknown = response.status === 204 ? null : await response.json().catch(() => null)
	if (!response.ok) {
		const message = options.i18n
			? (apiErrorTextOfBody(options.i18n, body) ??
				(isRecord(body) && typeof body.message === 'string' ? body.message : null) ??
				options.fallbackError ??
				tm(options.i18n)`操作失败，请重试`)
			: `${response.status} ${path}`
		throw new Error(message)
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- caller validates or types the response shape
	return body as T
}

/** POSTs JSON to a plugin action (`/api/forum/ext/${extId}/${action}`). */
export function postExtJson<T = unknown>(
	extId: string,
	action: string,
	payload: unknown = {},
	options?: PostForumOptions,
): Promise<T> {
	return postForumJson<T>(`/ext/${extId}/${action}`, payload, options)
}

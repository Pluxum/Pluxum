import { t } from '@lingui/core/macro'
import type { I18n } from '@lingui/core'

import { DRAFT_FLUSH_EVENT } from './drafts'

let i18n: I18n | null = null
let lastMutationAt = 0
const POST_MUTATION_BYPASS_MS = 10_000

/** The page's language, for messages worded outside React. */
export function setFetchI18n(current: I18n): void {
	i18n = current
}

/**
 * React Router's single-fetch encoding of an action that returned `{ ok: false, error: message }`,
 * the shape every action of this app answers a refusal with.
 */
function refusal(message: string, status: number): Response {
	// Editors save what is typed: the visitor may well reload next.
	window.dispatchEvent(new Event(DRAFT_FLUSH_EVENT))
	const encoded = [{ _1: 2 }, 'data', { _3: 4, _5: 6 }, 'ok', false, 'error', message]
	return new Response(`${JSON.stringify(encoded)}\n`, {
		status,
		headers: { 'content-type': 'text/x-script', 'X-Remix-Response': 'yes' },
	})
}

/**
 * `fetch` for the router. A write that never reached an action (no network, a proxy's error page, a
 * body over the limit) would replace the whole page with an error, and what was typed with it; it is
 * answered as a refusal instead, which the form shows beside the text.
 */
export async function resilientFetch(request: Request): Promise<Response> {
	if (request.method === 'GET' || request.method === 'HEAD') {
		// After any write, bypass short-lived `.data` prefetch cache so revalidation sees fresh data.
		if (lastMutationAt > 0 && Date.now() - lastMutationAt < POST_MUTATION_BYPASS_MS) {
			return fetch(new Request(request, { cache: 'no-cache' }))
		}
		return fetch(request)
	}
	if (i18n === null) {
		lastMutationAt = Date.now()
		return fetch(request)
	}
	lastMutationAt = Date.now()
	let response: Response
	try {
		response = await fetch(request)
	} catch (error) {
		if (error instanceof DOMException && error.name === 'AbortError') throw error
		return refusal(t(i18n)`网络异常，没有提交成功。内容还在，请检查网络后重试。`, 502)
	}
	const { status, headers } = response
	if (status < 400) return response
	if (headers.has('X-Remix-Response')) {
		// Action rejected (e.g. validation or rate limit): flush any unsaved draft text right away.
		window.dispatchEvent(new Event(DRAFT_FLUSH_EVENT))
		return response
	}
	return refusal(
		status === 413
			? t(i18n)`提交的内容过大，请精简后重试。`
			: t(i18n)`提交失败（${status}）。内容还在，请重试。`,
		status,
	)
}

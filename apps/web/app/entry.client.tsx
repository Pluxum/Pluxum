import { startTransition, StrictMode } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { HydratedRouter, type HydratedRouterProps } from 'react-router/dom'

import { expectHydration } from './lib/hydration'
import { loadInstalledWebPlugins } from './lib/installed-plugins'
import { guardViewTransitions } from './lib/view-transition'
import { loadWebPlugins } from './lib/web-plugins'

guardViewTransitions()

const DRAFT_FLUSH_EVENT = 'pluxum:draft-flush'

function actionErrorResponse(message: string, status = 502): Response {
	window.dispatchEvent(new Event(DRAFT_FLUSH_EVENT))
	const body = `${JSON.stringify([{ _1: 2 }, 'data', { _3: 4 }, 'error', message])}\n`
	return new Response(body, {
		status,
		headers: {
			'content-type': 'text/x-script',
			'X-Remix-Response': 'yes',
		},
	})
}

const resilientFetch: NonNullable<HydratedRouterProps['unstable_fetch']> = async (
	request,
	context,
) => {
	const isAction = request.method !== 'GET' && request.method !== 'HEAD'
	try {
		const response = await window.fetch(request)
		if (
			isAction &&
			response.status >= 400 &&
			!response.headers.has('X-Remix-Response') &&
			!response.headers.has('X-Remix-Redirect')
		) {
			if (response.status === 413) {
				return actionErrorResponse('提交内容过大，请精简后重试。', 413)
			}
			return actionErrorResponse(
				`请求失败（${response.status}），内容仍保留在编辑器中，请重试。`,
				response.status,
			)
		}
		return response
	} catch (error) {
		if (!isAction || (error instanceof DOMException && error.name === 'AbortError')) {
			throw error
		}
		return actionErrorResponse('网络异常，无法提交。内容仍保留在编辑器中，请检查网络后重试。')
	}
}

// Plugin web entries must be in place before hydration, so the first client render matches the
// server's. Otherwise this is React Router's default client entry.
async function hydrate(): Promise<void> {
	await Promise.all([loadWebPlugins(), loadInstalledWebPlugins()])
	expectHydration()
	startTransition(() => {
		hydrateRoot(
			document,
			<StrictMode>
				<HydratedRouter unstable_fetch={resilientFetch} />
			</StrictMode>,
		)
	})
}

void hydrate()

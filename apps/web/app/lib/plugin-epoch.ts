// The server stamps every response with the plugin epoch; it changes when an admin starts, stops
// or installs a plugin. Plugin code is loaded once per page, so after a change the next route
// navigation becomes a full page load, which brings the new plugin set (and import map) along.

export const PLUGIN_EPOCH_HEADER = 'x-pluxum-plugin-epoch'

function parseEpoch(raw: string | null): number | null {
	if (raw === null) return null
	const value = Number(raw)
	return Number.isSafeInteger(value) && value > 0 ? value : null
}

function requestOf(
	input: RequestInfo | URL,
	init?: RequestInit,
): { url: URL; method: string } | null {
	try {
		const url = new URL(input instanceof Request ? input.url : String(input), window.location.href)
		const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
		return { url, method }
	} catch {
		return null
	}
}

function isSafeSameOriginPath(target: string, origin: string): boolean {
	if (!target.startsWith('/') || target.startsWith('//')) return false
	try {
		return new URL(target, origin).origin === origin
	} catch {
		return false
	}
}

/** The page a React Router data request (`/x.data`, `/_root.data`) loads data for. */
export function pageOfDataRequest(url: URL): string {
	const path = url.pathname.endsWith('.data')
		? url.pathname.slice(0, -'.data'.length)
		: url.pathname
	if (path !== '/_root' && path !== '' && !isSafeSameOriginPath(path, url.origin)) return '/'
	const pathname = path === '/_root' || path === '' ? '/' : path
	const params = new URLSearchParams(url.search)
	params.delete('_routes')
	const query = params.toString()
	const target = query === '' ? pathname : `${pathname}?${query}`
	return isSafeSameOriginPath(target, url.origin) ? target : '/'
}

function reloadTo(url: URL): Promise<Response> {
	const target = pageOfDataRequest(url)
	window.location.assign(isSafeSameOriginPath(target, window.location.origin) ? target : '/')
	return new Promise<Response>(() => undefined)
}

/** Watches same-origin responses; once the epoch moved, a navigation's data request reloads instead. */
let watching = false

export function watchPluginEpoch(initial: number): void {
	// Once per page: StrictMode runs effects twice in development.
	if (watching) return
	watching = true
	let current: number | null = initial > 0 ? initial : null
	let stale = false
	const original = window.fetch.bind(window)
	window.fetch = async (input, init) => {
		const parsed = requestOf(input, init)
		if (parsed === null) return original(input, init)
		const { url, method } = parsed
		const sameOrigin = url.origin === window.location.origin
		const isDataNavigation = sameOrigin && method === 'GET' && url.pathname.endsWith('.data')
		if (stale && isDataNavigation) {
			return reloadTo(url)
		}
		const response = await original(input, init)
		if (sameOrigin) {
			const seen = parseEpoch(response.headers.get(PLUGIN_EPOCH_HEADER))
			if (seen !== null) {
				if (current === null) current = seen
				else if (seen !== current) {
					stale = true
					if (isDataNavigation) return reloadTo(url)
				}
			}
		}
		return response
	}
}

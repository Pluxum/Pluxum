// The server stamps every response with the plugin epoch; it changes when an admin starts, stops
// or installs a plugin. Plugin code is loaded once per page, so after a change the next route
// navigation becomes a full page load, which brings the new plugin set (and import map) along.

export const PLUGIN_EPOCH_HEADER = 'x-pluxum-plugin-epoch'

function parseEpoch(raw: string | null): number | null {
	if (raw === null) return null
	const value = Number(raw)
	return Number.isSafeInteger(value) && value > 0 ? value : null
}

function requestOf(input: RequestInfo | URL, init?: RequestInit): { url: URL; method: string } {
	const url = new URL(input instanceof Request ? input.url : String(input), window.location.href)
	const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
	return { url, method }
}

/** The page a React Router data request (`/x.data`, `/_root.data`) loads data for. */
export function pageOfDataRequest(url: URL): string {
	const path = url.pathname.slice(0, -'.data'.length)
	const pathname = path === '/_root' || path === '' ? '/' : path
	const params = new URLSearchParams(url.search)
	params.delete('_routes')
	const query = params.toString()
	return query === '' ? pathname : `${pathname}?${query}`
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
		const { url, method } = requestOf(input, init)
		const sameOrigin = url.origin === window.location.origin
		if (stale && sameOrigin && method === 'GET' && url.pathname.endsWith('.data')) {
			window.location.assign(pageOfDataRequest(url))
			return new Promise<Response>(() => undefined)
		}
		const response = await original(input, init)
		if (sameOrigin) {
			const seen = parseEpoch(response.headers.get(PLUGIN_EPOCH_HEADER))
			if (seen !== null) {
				if (current === null) current = seen
				else if (seen !== current) stale = true
			}
		}
		return response
	}
}

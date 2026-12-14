import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { Readable } from 'node:stream'
import type { PluginHttp, PluginHttpRequestInit, PluginLogger } from '@pluxum/sdk'

const reserved = new BlockList()
reserved.addSubnet('0.0.0.0', 8, 'ipv4')
reserved.addSubnet('10.0.0.0', 8, 'ipv4')
reserved.addSubnet('100.64.0.0', 10, 'ipv4')
reserved.addSubnet('127.0.0.0', 8, 'ipv4')
reserved.addSubnet('169.254.0.0', 16, 'ipv4')
reserved.addSubnet('172.16.0.0', 12, 'ipv4')
reserved.addSubnet('192.0.0.0', 24, 'ipv4')
reserved.addSubnet('192.0.2.0', 24, 'ipv4')
reserved.addSubnet('192.88.99.0', 24, 'ipv4')
reserved.addSubnet('192.168.0.0', 16, 'ipv4')
reserved.addSubnet('198.18.0.0', 15, 'ipv4')
reserved.addSubnet('198.51.100.0', 24, 'ipv4')
reserved.addSubnet('203.0.113.0', 24, 'ipv4')
reserved.addSubnet('224.0.0.0', 4, 'ipv4')
reserved.addSubnet('240.0.0.0', 4, 'ipv4')

const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
const reservedV6 = new BlockList()
reservedV6.addSubnet('2001::', 23, 'ipv6')
reservedV6.addSubnet('2001:db8::', 32, 'ipv6')
reservedV6.addSubnet('2002::', 16, 'ipv6')
reservedV6.addSubnet('3fff::', 20, 'ipv6')

function publicAddress(address: string): boolean {
	const v = isIP(address)
	if (v === 4) return !reserved.check(address, 'ipv4')
	if (v === 6) return globalV6.check(address, 'ipv6') && !reservedV6.check(address, 'ipv6')
	return false
}

export function publicHttpUrl(raw: string): boolean {
	let url: URL
	try {
		url = new URL(raw)
	} catch {
		return false
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
	if (url.username !== '' || url.password !== '') return false
	const host = url.hostname.replace(/^\[|\]$/g, '')
	if (isIP(host) !== 0) return publicAddress(host)
	return host.length > 0
}

const REQUEST_TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 3
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** The response body as it arrives, erroring (and dropping the socket) past `limit` bytes. */
function limitedBody(res: http.IncomingMessage, limit: number): ReadableStream<Uint8Array> {
	let bytes = 0
	const meter = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			bytes += chunk.byteLength
			if (bytes > limit) controller.error(new TypeError('Response too large'))
			else controller.enqueue(chunk)
		},
	})
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an HTTP response yields bytes
	return (Readable.toWeb(res) as ReadableStream<Uint8Array>).pipeThrough(meter)
}

function toResponse(res: http.IncomingMessage, method: string, limit: number): Response {
	const status = res.statusCode ?? 500
	const headers = new Headers()
	for (const [name, value] of Object.entries(res.headers)) {
		for (const item of [value ?? []].flat()) headers.append(name, item)
	}
	const empty = method === 'HEAD' || status === 204 || status === 205 || status === 304
	if (empty) res.resume()
	else if (Number(headers.get('content-length')) > limit) {
		res.destroy()
		throw new TypeError('Response too large')
	}
	return new Response(empty ? null : limitedBody(res, limit), {
		status,
		statusText: res.statusMessage,
		headers,
	})
}

async function hop(
	url: URL,
	init: PluginHttpRequestInit,
	method: string,
	signal: AbortSignal,
): Promise<Response> {
	const host = url.hostname.replace(/^\[|\]$/g, '')
	const peers =
		isIP(host) !== 0 ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
	if (peers.length === 0 || peers.some((peer) => !publicAddress(peer.address))) {
		throw new TypeError('Refused connection to non-public address')
	}
	const peer = peers[0]
	if (!peer) throw new TypeError('Refused connection to non-public address')

	const headers = new Headers(init.headers)
	headers.set('host', url.host)
	let body: Uint8Array | undefined
	if (init.body !== undefined && init.body !== null) {
		// Encodes any `BodyInit` the way `fetch` would, content type included.
		const encoded = new Response(init.body)
		body = new Uint8Array(await encoded.arrayBuffer())
		const type = encoded.headers.get('content-type')
		if (type && !headers.has('content-type')) headers.set('content-type', type)
	}

	const transport = url.protocol === 'https:' ? https : http
	const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port)

	const res = await new Promise<http.IncomingMessage>((resolveResponse, rejectResponse) => {
		const req = transport.request(
			{
				hostname: peer.address,
				port,
				path: `${url.pathname}${url.search}`,
				method,
				headers: Object.fromEntries(headers.entries()),
				servername: isIP(host) !== 0 ? undefined : host,
				agent: false,
				signal,
			},
			resolveResponse,
		)
		req.on('error', rejectResponse)
		if (body !== undefined) req.write(body)
		req.end()
	})
	return toResponse(res, method, init.maxResponseBytes ?? MAX_RESPONSE_BYTES)
}

export function redirectInit(
	url: URL,
	nextUrl: URL,
	init: PluginHttpRequestInit,
): PluginHttpRequestInit {
	if (url.origin === nextUrl.origin) return init
	const headers = new Headers(init.headers)
	for (const name of ['authorization', 'cookie', 'proxy-authorization']) headers.delete(name)
	return { ...init, headers }
}

async function followRedirects(
	url: URL,
	init: PluginHttpRequestInit,
	method: string,
	signal: AbortSignal,
	hops: number,
): Promise<Response> {
	const res = await hop(url, init, method, signal)
	if (method !== 'GET' || !REDIRECT_STATUSES.has(res.status)) return res
	const location = res.headers.get('location')
	if (!location) return res
	await res.body?.cancel()
	if (hops >= MAX_REDIRECTS) throw new TypeError('Too many redirects')
	const nextUrl = new URL(location, url)
	if (!publicHttpUrl(nextUrl.href)) throw new TypeError('Refused redirect to non-public URL')
	return followRedirects(nextUrl, redirectInit(url, nextUrl, init), method, signal, hops + 1)
}

/**
 * Outbound HTTP fetch with SSRF protection, DNS pinning and a redirect cap. The body streams,
 * bounded by `maxResponseBytes` and `timeoutMs`.
 */
export async function fetchPublicHttp(
	raw: string,
	init: PluginHttpRequestInit = {},
): Promise<Response> {
	const deadline = AbortSignal.timeout(init.timeoutMs ?? REQUEST_TIMEOUT_MS)
	const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline

	const url = new URL(raw)
	if (!publicHttpUrl(url.href)) throw new TypeError('Refused non-public HTTP URL')

	const method = (init.method ?? 'GET').toUpperCase()
	return followRedirects(url, init, method, signal, 0)
}

export function createPluginOutboundHttp(
	pluginId: string,
	allowedHosts: readonly string[] | undefined,
	logger: PluginLogger,
): PluginHttp {
	return {
		async fetch(url, init) {
			if (allowedHosts) {
				let hostname: string | undefined
				try {
					hostname = new URL(url).hostname
				} catch {
					hostname = undefined
				}
				if (hostname && !allowedHosts.includes(hostname) && !allowedHosts.includes('*')) {
					logger.warn('Outbound HTTP request to undeclared host', {
						pluginId,
						host: hostname,
					})
				}
			}
			return fetchPublicHttp(url, init)
		},
	}
}

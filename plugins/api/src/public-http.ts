import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'

const reserved = new BlockList()
for (const [address, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
] as const)
	reserved.addSubnet(address, prefix, 'ipv4')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
for (const [address, prefix] of [
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
	['3fff::', 20],
] as const)
	reserved.addSubnet(address, prefix, 'ipv6')

function publicAddress(ip: string): boolean {
	return isIP(ip) === 4
		? !reserved.check(ip, 'ipv4')
		: isIP(ip) === 6 && globalV6.check(ip, 'ipv6') && !reserved.check(ip, 'ipv6')
}

export function publicHttpUrl(raw: string): boolean {
	try {
		const url = new URL(raw)
		const host = url.hostname.replace(/^\[|\]$/gu, '')
		return (
			['http:', 'https:'].includes(url.protocol) &&
			!url.username &&
			!url.password &&
			(!isIP(host) || publicAddress(host))
		)
	} catch {
		return false
	}
}

/** Resolve and pin the actual peer on every hop. Signed deliveries stay bound to one destination. */
export async function fetchPublicHttp(raw: string, init: RequestInit = {}): Promise<Response> {
	const signal = init.signal
		? AbortSignal.any([init.signal, AbortSignal.timeout(10_000)])
		: AbortSignal.timeout(10_000)
	async function visit(url: URL, hop: number): Promise<Response> {
		if (!publicHttpUrl(url.href)) throw new Error('Invalid public HTTP destination')
		const host = url.hostname.replace(/^\[|\]$/gu, '')
		const peers = isIP(host) ? [{ address: host }] : await lookup(host, { all: true })
		const peer = peers[0]
		if (!peer || peers.some((row) => !publicAddress(row.address)))
			throw new Error('Destination is outside the public network')
		const headers = new Headers(init.headers)
		headers.set('host', url.host)
		if (init.body != null && typeof init.body !== 'string')
			throw new TypeError('Expected a text request body')
		const body = init.body
		const response = await new Promise<Response>((resolve, reject) => {
			const send = url.protocol === 'https:' ? httpsRequest : httpRequest
			const req = send(
				{
					hostname: peer.address,
					servername: isIP(host) ? undefined : host,
					port: url.port || undefined,
					path: url.pathname + url.search,
					method: init.method ?? 'GET',
					headers: Object.fromEntries(headers),
					signal,
					agent: false,
				},
				(res) => {
					const chunks: Buffer[] = []
					let size = 0
					res.on('error', reject)
					res.on('data', (chunk: Buffer) => {
						size += chunk.length
						if (size > 2_097_152) res.destroy(new Error('Remote response too large'))
						else chunks.push(chunk)
					})
					res.on('end', () => {
						const status = res.statusCode ?? 502
						const responseHeaders = new Headers()
						for (const [name, value] of Object.entries(res.headers))
							if (typeof value === 'string') responseHeaders.set(name, value)
						resolve(
							new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), {
								status,
								headers: responseHeaders,
							}),
						)
					})
				},
			)
			req.on('error', reject)
			req.end(body)
		})
		const location = response.headers.get('location')
		if (
			!location ||
			![301, 302, 303, 307, 308].includes(response.status) ||
			(init.method ?? 'GET') !== 'GET'
		)
			return response
		if (hop === 3) throw new Error('Too many redirects')
		return visit(new URL(location, url), hop + 1)
	}
	return visit(new URL(raw), 0)
}

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { CompactSign, exportJWK, generateKeyPair } from 'jose'
import type { SafetyListSource } from '../../src/installer/safety-list.ts'

export interface ListContent {
	readonly sequence: number
	readonly expiresAt?: string
	readonly advisories?: readonly unknown[]
	readonly reviewed?: readonly unknown[]
	readonly format?: number
}

export interface FakeMarket {
	readonly source: SafetyListSource
	/** Status codes answered so far. */
	readonly answers: number[]
	sign(
		content: ListContent,
		header?: { readonly kid?: string; readonly typ?: string },
	): Promise<string>
	/** Serves `body` from now on; `null` answers 503. */
	serve(body: string | null): void
	publish(content: ListContent): Promise<void>
	close(): Promise<void>
}

export const advisory = (fields: Readonly<Record<string, unknown>>) => ({
	id: 'PXA-1',
	level: 'malicious',
	reason: { 'zh-CN': '窃取令牌', en: 'Steals tokens' },
	publishedAt: '2026-12-20T00:00:00Z',
	...fields,
})

/** Serves a safety list signed with a key made for the test, with an ETag like a CDN would. */
export async function startFakeMarket(): Promise<FakeMarket> {
	const { publicKey, privateKey } = await generateKeyPair('EdDSA', { extractable: true })
	const { x = '' } = await exportJWK(publicKey)
	const answers: number[] = []
	let body: string | null = null
	const server = createServer((request, response) => {
		const etag = `"${body?.slice(-16)}"`
		response.statusCode =
			body === null ? 503 : request.headers['if-none-match'] === etag ? 304 : 200
		answers.push(response.statusCode)
		response.setHeader('etag', etag)
		response.end(response.statusCode === 200 ? body : undefined)
	})
	await new Promise<void>((done) => {
		server.listen(0, '127.0.0.1', done)
	})
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server has a port
	const { port } = server.address() as AddressInfo
	const sign: FakeMarket['sign'] = (content, header = {}) =>
		new CompactSign(
			new TextEncoder().encode(
				JSON.stringify({
					format: 1,
					issuedAt: '2026-12-21T00:00:00Z',
					expiresAt: '2099-01-01T00:00:00Z',
					advisories: [],
					...content,
				}),
			),
		)
			.setProtectedHeader({ alg: 'EdDSA', kid: 'k1', typ: 'pluxum-safety-list', ...header })
			.sign(privateKey)
	const serve = (next: string | null) => {
		body = next
	}
	return {
		source: { url: `http://127.0.0.1:${port}/safety.jws`, keys: { k1: x } },
		answers,
		sign,
		serve,
		publish: async (content) => serve(await sign(content)),
		close: () =>
			new Promise<void>((done) => {
				server.close(() => done())
				server.closeAllConnections()
			}),
	}
}

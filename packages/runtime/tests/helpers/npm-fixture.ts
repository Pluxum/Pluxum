import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'

export interface TarEntry {
	readonly path: string
	readonly content?: string | Uint8Array
	/** ustar type flag: `0` file, `1` hardlink, `2` symlink, `5` directory. */
	readonly type?: string
	readonly linkpath?: string
	readonly mode?: number
}

function octal(value: number, length: number): string {
	return value.toString(8).padStart(length - 1, '0')
}

function tarHeader(entry: TarEntry, size: number): Buffer {
	const header = Buffer.alloc(512)
	header.write(entry.path, 0, 100, 'utf8')
	header.write(octal(entry.mode ?? 0o644, 8), 100)
	header.write(octal(0, 8), 108)
	header.write(octal(0, 8), 116)
	header.write(octal(size, 12), 124)
	header.write(octal(0, 12), 136)
	header.write('        ', 148)
	header.write(entry.type ?? '0', 156)
	header.write(entry.linkpath ?? '', 157, 100, 'utf8')
	header.write('ustar\0', 257)
	header.write('00', 263)
	const checksum = header.reduce((sum, byte) => sum + byte, 0)
	header.write(`${octal(checksum, 7)}\0 `, 148)
	return header
}

export function packTar(entries: readonly TarEntry[]): Buffer {
	const blocks = entries.flatMap((entry) => {
		const body = Buffer.from(entry.content ?? '')
		return [tarHeader(entry, body.length), body, Buffer.alloc((512 - (body.length % 512)) % 512)]
	})
	return Buffer.concat([...blocks, Buffer.alloc(1024)])
}

export function packTgz(entries: readonly TarEntry[]): Buffer {
	return gzipSync(packTar(entries))
}

export function sha512Sri(data: Uint8Array): string {
	return `sha512-${createHash('sha512').update(data).digest('base64')}`
}

export interface PublishOptions {
	readonly publishedAt?: string | null
	readonly integrity?: string | null
	readonly tarballUrl?: string
	readonly attestations?: unknown
	/** npm account; `alice` unless given. */
	readonly publisher?: string
}

export interface FakeNpmRegistry {
	readonly url: string
	publish(name: string, version: string, tarball: Buffer, options?: PublishOptions): void
	close(): Promise<void>
}

/** A local HTTP server that answers like the npm registry for the packages given to `publish`. */
export async function startFakeNpmRegistry(): Promise<FakeNpmRegistry> {
	const responses = new Map<string, Buffer>()
	const packuments = new Map<
		string,
		{ versions: Record<string, unknown>; time: Record<string, string>; latest: string }
	>()
	const server = createServer((request, response) => {
		const body = responses.get(decodeURIComponent(request.url ?? ''))
		response.statusCode = body ? 200 : 404
		response.end(body ?? '{"error":"not found"}')
	})
	await new Promise<void>((done) => {
		server.listen(0, '127.0.0.1', done)
	})
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server has a port
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`

	return {
		url,
		publish(name, version, tarball, options = {}) {
			const tarballPath = `/${name}/-/${version}.tgz`
			responses.set(tarballPath, tarball)
			const packument = packuments.get(name) ?? { versions: {}, time: {}, latest: version }
			packuments.set(name, packument)
			packument.latest = version
			packument.versions[version] = {
				name,
				version,
				_npmUser: { name: options.publisher ?? 'alice' },
				dist: {
					tarball: options.tarballUrl ?? new URL(tarballPath, url).href,
					integrity:
						options.integrity === null ? undefined : (options.integrity ?? sha512Sri(tarball)),
					attestations: options.attestations
						? { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } }
						: undefined,
				},
			}
			if (options.publishedAt === null) {
				delete packument.time[version]
			} else {
				packument.time[version] = options.publishedAt ?? '2026-01-01T00:00:00.000Z'
			}
			if (options.attestations) {
				responses.set(
					`/-/npm/v1/attestations/${name}@${version}`,
					Buffer.from(JSON.stringify({ attestations: options.attestations })),
				)
			}
			responses.set(
				`/${name}`,
				Buffer.from(
					JSON.stringify({
						name,
						'dist-tags': { latest: packument.latest },
						versions: packument.versions,
						time: packument.time,
					}),
				),
			)
		},
		close: () =>
			new Promise<void>((done) => {
				server.close(() => done())
				server.closeAllConnections()
			}),
	}
}

import { createHash } from 'node:crypto'
import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { PluginStorage, StoredObject } from '@pluxum/sdk'
import { S3mini } from 's3mini'

export type RuntimeStorageDriverConfig =
	| Readonly<{ type: 'local'; rootDir: string }>
	| Readonly<{
			type: 's3'
			endpoint: string
			accessKeyId: string
			secretAccessKey: string
			region?: string
	  }>

function normalizeObjectKey(pluginId: string, key: string): string {
	const cleaned = key.replace(/^\/+/, '')
	if (cleaned === '' || cleaned.includes('\0') || cleaned.split('/').includes('..')) {
		throw new TypeError(`Invalid storage key "${key}"`)
	}
	return `${pluginId}/${cleaned}`
}

function localPaths(rootDir: string, scopedKey: string): { bin: string; meta: string } {
	const digest = createHash('sha256').update(scopedKey, 'utf8').digest('hex')
	const dir = resolve(rootDir, digest.slice(0, 2))
	return { bin: resolve(dir, `${digest}.bin`), meta: resolve(dir, `${digest}.json`) }
}

function ignoreEnoent(error: unknown): void {
	if (typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'ENOENT') return
	throw error
}

export class RuntimeStorageManager {
	private readonly driver: RuntimeStorageDriverConfig
	private readonly s3?: S3mini

	constructor(driver: RuntimeStorageDriverConfig) {
		this.driver = driver
		if (driver.type === 's3') {
			this.s3 = new S3mini({
				endpoint: driver.endpoint,
				accessKeyId: driver.accessKeyId,
				secretAccessKey: driver.secretAccessKey,
				region: driver.region ?? 'auto',
			})
		}
	}

	forPlugin(pluginId: string): PluginStorage {
		if (this.driver.type === 's3' && this.s3) {
			const client = this.s3
			return {
				async put(key, body, options) {
					const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
					await client.putObject(
						normalizeObjectKey(pluginId, key),
						Buffer.from(bytes),
						options?.contentType ?? 'application/octet-stream',
					)
				},
				async get(key): Promise<StoredObject | null> {
					const res = await client.getObjectResponse(normalizeObjectKey(pluginId, key))
					if (!res) return null
					const etag = res.headers.get('etag') ?? undefined
					return {
						body: new Uint8Array(await res.arrayBuffer()),
						contentType: res.headers.get('content-type') ?? 'application/octet-stream',
						etag: etag ? client.sanitizeETag(etag) : undefined,
					}
				},
				async delete(key) {
					await client.deleteObject(normalizeObjectKey(pluginId, key))
				},
				async exists(key) {
					return (await client.objectExists(normalizeObjectKey(pluginId, key))) === true
				},
			}
		}

		const rootDir = resolve(this.driver.type === 'local' ? this.driver.rootDir : '.')
		return {
			async put(key, body, options) {
				const scoped = normalizeObjectKey(pluginId, key)
				const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
				const contentType = options?.contentType ?? 'application/octet-stream'
				const etag = createHash('sha256').update(bytes).digest('hex')
				const { bin, meta } = localPaths(rootDir, scoped)
				await mkdir(dirname(bin), { recursive: true })
				const suffix = `${process.pid}.${Math.random().toString(16).slice(2)}`
				await writeFile(`${bin}.${suffix}.tmp`, bytes)
				await rename(`${bin}.${suffix}.tmp`, bin)
				await writeFile(
					`${meta}.${suffix}.tmp`,
					JSON.stringify({ key: scoped, contentType, etag }),
					'utf8',
				)
				await rename(`${meta}.${suffix}.tmp`, meta)
			},
			async get(key): Promise<StoredObject | null> {
				const { bin, meta } = localPaths(rootDir, normalizeObjectKey(pluginId, key))
				try {
					const [rawBin, rawMeta] = await Promise.all([readFile(bin), readFile(meta, 'utf8')])
					const parsed: unknown = JSON.parse(rawMeta)
					const str = (k: string): string | undefined =>
						typeof parsed === 'object' &&
						parsed !== null &&
						typeof Reflect.get(parsed, k) === 'string'
							? String(Reflect.get(parsed, k))
							: undefined
					return {
						body: new Uint8Array(rawBin),
						contentType: str('contentType') ?? 'application/octet-stream',
						etag: str('etag'),
					}
				} catch (error) {
					ignoreEnoent(error)
					return null
				}
			},
			async delete(key) {
				const { bin, meta } = localPaths(rootDir, normalizeObjectKey(pluginId, key))
				await Promise.all([unlink(bin).catch(ignoreEnoent), unlink(meta).catch(ignoreEnoent)])
			},
			async exists(key) {
				try {
					await access(localPaths(rootDir, normalizeObjectKey(pluginId, key)).bin)
					return true
				} catch {
					return false
				}
			},
		}
	}
}

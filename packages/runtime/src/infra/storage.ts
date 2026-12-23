import { createHash } from 'node:crypto'
import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { PluginStorage, StoredObject } from '@pluxum/sdk'
import { S3mini } from 's3mini'
import { isEnoent } from '../internal.ts'

export type RuntimeStorageS3Config = Readonly<{
	type: 's3'
	endpoint: string
	accessKeyId?: string
	secretAccessKey?: string
	region?: string
	requestSizeInBytes?: number
	requestAbortTimeout?: number
	minPartSize?: number
	fetch?: typeof fetch
}>

export type RuntimeStorageDriverConfig =
	| Readonly<{ type: 'local'; rootDir: string }>
	| RuntimeStorageS3Config

type LegacyFallbackBase = Readonly<{
	plugins?: readonly string[]
	readOnly?: boolean
}>

export type RuntimeLegacyStorageFallback =
	| (LegacyFallbackBase &
			Readonly<{
				/** Read/exists/delete fallback to unprefixed keys on the primary driver (same S3 bucket or local dir). */
				type: 'unprefixed'
			}>)
	| (LegacyFallbackBase & RuntimeStorageS3Config)

export interface RuntimeStorageManagerOptions {
	readonly legacyFallbacks?: readonly RuntimeLegacyStorageFallback[]
}

interface StorageBackend {
	put(key: string, bytes: Uint8Array, contentType: string): Promise<void>
	get(key: string): Promise<StoredObject | null>
	delete(key: string): Promise<void>
	exists(key: string): Promise<boolean>
	ensureBucket?(): Promise<boolean>
}

interface ActiveLegacyFallback {
	readonly backend: StorageBackend
	readonly plugins?: ReadonlySet<string>
	readonly readOnly: boolean
}

function cleanStorageKey(key: string): string {
	const cleaned = key.replace(/^\/+/, '')
	if (cleaned === '' || cleaned.includes('\0') || cleaned.split('/').includes('..')) {
		throw new TypeError(`Invalid storage key "${key}"`)
	}
	return cleaned
}

function localPaths(rootDir: string, objectKey: string): { bin: string; meta: string } {
	const digest = createHash('sha256').update(objectKey, 'utf8').digest('hex')
	const dir = resolve(rootDir, digest.slice(0, 2))
	return { bin: resolve(dir, `${digest}.bin`), meta: resolve(dir, `${digest}.json`) }
}

function ignoreEnoent(error: unknown): void {
	if (!isEnoent(error)) throw error
}

function createS3Backend(config: Omit<RuntimeStorageS3Config, 'type'>): StorageBackend {
	const client = new S3mini({
		endpoint: config.endpoint,
		accessKeyId: config.accessKeyId ?? '',
		secretAccessKey: config.secretAccessKey ?? '',
		region: config.region ?? 'auto',
		...(config.requestSizeInBytes === undefined
			? {}
			: { requestSizeInBytes: config.requestSizeInBytes }),
		...(config.requestAbortTimeout === undefined
			? {}
			: { requestAbortTimeout: config.requestAbortTimeout }),
		...(config.minPartSize === undefined ? {} : { minPartSize: config.minPartSize }),
		...(config.fetch === undefined ? {} : { fetch: config.fetch }),
	})

	return {
		async put(key, bytes, contentType) {
			await client.putAnyObject(key, Buffer.from(bytes), contentType)
		},
		async get(key) {
			const res = await client.getObjectResponse(key)
			if (!res) return null
			const etag = res.headers.get('etag') ?? undefined
			return {
				body: new Uint8Array(await res.arrayBuffer()),
				contentType: res.headers.get('content-type') ?? 'application/octet-stream',
				etag: etag ? client.sanitizeETag(etag) : undefined,
			}
		},
		async delete(key) {
			await client.deleteObject(key)
		},
		async exists(key) {
			return (await client.objectExists(key)) === true
		},
		async ensureBucket() {
			const exists = await client.bucketExists()
			if (exists) return false
			return client.createBucket()
		},
	}
}

function createHashedLocalBackend(objectsDir: string): StorageBackend {
	const resolvedDir = resolve(objectsDir)
	return {
		async put(key, bytes, contentType) {
			const etag = createHash('sha256').update(bytes).digest('hex')
			const { bin, meta } = localPaths(resolvedDir, key)
			await mkdir(dirname(bin), { recursive: true })
			const suffix = `${process.pid}.${Math.random().toString(16).slice(2)}`
			await writeFile(`${bin}.${suffix}.tmp`, bytes)
			await rename(`${bin}.${suffix}.tmp`, bin)
			await writeFile(`${meta}.${suffix}.tmp`, JSON.stringify({ key, contentType, etag }), 'utf8')
			await rename(`${meta}.${suffix}.tmp`, meta)
		},
		async get(key) {
			const { bin, meta } = localPaths(resolvedDir, key)
			try {
				const [rawBin, rawMeta] = await Promise.all([readFile(bin), readFile(meta, 'utf8')])
				const parsed: unknown = JSON.parse(rawMeta)
				const str = (field: string): string | undefined => {
					const val: unknown =
						typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, field) : undefined
					return typeof val === 'string' ? val : undefined
				}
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
			const { bin, meta } = localPaths(resolvedDir, key)
			await Promise.all([unlink(bin).catch(ignoreEnoent), unlink(meta).catch(ignoreEnoent)])
		},
		async exists(key) {
			try {
				await access(localPaths(resolvedDir, key).bin)
				return true
			} catch {
				return false
			}
		},
	}
}

export class RuntimeStorageManager {
	private readonly primary: StorageBackend
	private readonly legacyFallbacks: readonly ActiveLegacyFallback[]

	constructor(driver: RuntimeStorageDriverConfig, options: RuntimeStorageManagerOptions = {}) {
		this.primary =
			driver.type === 's3'
				? createS3Backend(driver)
				: createHashedLocalBackend(resolve(driver.rootDir))
		this.legacyFallbacks = (options.legacyFallbacks ?? []).map((fallback) => {
			const plugins = fallback.plugins ? new Set(fallback.plugins) : undefined
			const readOnly = fallback.readOnly ?? false
			if (fallback.type === 'unprefixed') {
				return { backend: this.primary, plugins, readOnly }
			}
			return { backend: createS3Backend(fallback), plugins, readOnly }
		})
	}

	async ensureBucket(): Promise<boolean> {
		return this.primary.ensureBucket ? this.primary.ensureBucket() : false
	}

	forPlugin(pluginId: string): PluginStorage {
		const primary = this.primary
		const fallbacks = this.legacyFallbacks.filter((fb) => !fb.plugins || fb.plugins.has(pluginId))

		return {
			async put(key, body, options) {
				const cleaned = cleanStorageKey(key)
				const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
				await primary.put(
					`${pluginId}/${cleaned}`,
					bytes,
					options?.contentType ?? 'application/octet-stream',
				)
			},
			async get(key): Promise<StoredObject | null> {
				const cleaned = cleanStorageKey(key)
				const hit = await primary.get(`${pluginId}/${cleaned}`)
				if (hit) return hit
				for (const fallback of fallbacks) {
					// oxlint-disable-next-line no-await-in-loop -- ordered fallback lookup stops on first hit
					const legacyHit = await fallback.backend.get(cleaned)
					if (legacyHit) return legacyHit
				}
				return null
			},
			async delete(key) {
				const cleaned = cleanStorageKey(key)
				await primary.delete(`${pluginId}/${cleaned}`)
				for (const fallback of fallbacks) {
					if (fallback.readOnly) continue
					// oxlint-disable-next-line no-await-in-loop -- sequential cleanup across fallback stores
					await fallback.backend.delete(cleaned)
				}
			},
			async exists(key) {
				const cleaned = cleanStorageKey(key)
				if (await primary.exists(`${pluginId}/${cleaned}`)) return true
				for (const fallback of fallbacks) {
					// oxlint-disable-next-line no-await-in-loop -- ordered fallback existence check
					if (await fallback.backend.exists(cleaned)) return true
				}
				return false
			},
		}
	}
}

import { createHash } from 'node:crypto'
import { access, mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { PluginStorage, StoredObject } from '@pluxum/sdk'
import { S3mini } from 's3mini'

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

export type RuntimeLegacyStorageFallback =
	| Readonly<{
			/** Read/exists/delete fallback to unprefixed keys on the primary driver (same S3 bucket or local dir). */
			type: 'unprefixed'
			plugins?: readonly string[]
			readOnly?: boolean
	  }>
	| Readonly<{
			/** Read/exists/delete fallback to Pluxel `ForumStoragePlugin` local bucket (`<rootDir>/forum-buckets/<hex(bucketName)>`). */
			type: 'pluxel-local'
			rootDir: string
			bucketName?: string
			plugins?: readonly string[]
			readOnly?: boolean
	  }>
	| Readonly<{
			/** Read/exists/delete fallback to `@pluxel/plugin-storage` `LocalS3Client` v1 layout (`<rootDir>/buckets/.../v1/objects/.../.object`). */
			type: 'pluxel-storage-local'
			rootDir: string
			bucketName?: string
			plugins?: readonly string[]
			readOnly?: boolean
	  }>
	| Readonly<{
			/** Read/exists/delete fallback to a separate legacy S3 bucket using unprefixed keys. */
			type: 's3'
			endpoint: string
			accessKeyId?: string
			secretAccessKey?: string
			region?: string
			requestSizeInBytes?: number
			requestAbortTimeout?: number
			minPartSize?: number
			fetch?: typeof fetch
			plugins?: readonly string[]
			readOnly?: boolean
	  }>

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
	if (typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'ENOENT') return
	throw error
}

function isEnoent(error: unknown): boolean {
	return typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'ENOENT'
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
				const str = (field: string): string | undefined =>
					typeof parsed === 'object' &&
					parsed !== null &&
					typeof Reflect.get(parsed, field) === 'string'
						? String(Reflect.get(parsed, field))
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

const PLUXS3_BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'
const PLUXS3_PATH_CHUNK_LENGTH = 100
const PLUXS3_FOOTER_MAGIC = Buffer.from('PLUXS301', 'ascii')
const PLUXS3_FOOTER_BYTES = 4 + PLUXS3_FOOTER_MAGIC.byteLength
const PLUXS3_MAX_HEADER_BYTES = 64 * 1024

function encodePluxS3PathComponents(value: string): string[] {
	const bytes = Buffer.from(value, 'utf8')
	let bits = 0
	let bitCount = 0
	let encoded = ''
	for (const byte of bytes) {
		bits = (bits << 8) | byte
		bitCount += 8
		while (bitCount >= 5) {
			bitCount -= 5
			encoded += PLUXS3_BASE32_ALPHABET[(bits >>> bitCount) & 31]
		}
	}
	if (bitCount > 0) encoded += PLUXS3_BASE32_ALPHABET[(bits << (5 - bitCount)) & 31]
	const components: string[] = []
	for (let offset = 0; offset < encoded.length; offset += PLUXS3_PATH_CHUNK_LENGTH) {
		components.push(encoded.slice(offset, offset + PLUXS3_PATH_CHUNK_LENGTH))
	}
	return components
}

async function readExact(
	file: Awaited<ReturnType<typeof open>>,
	target: Buffer,
	offset = 0,
): Promise<void> {
	if (offset >= target.byteLength) return
	const { bytesRead } = await file.read(target, offset, target.byteLength - offset, offset)
	if (bytesRead === 0) return
	await readExact(file, target, offset + bytesRead)
}

async function readPluxelStorageV1Object(
	objectPath: string,
	readBody: boolean,
): Promise<StoredObject | null> {
	let file
	try {
		file = await open(objectPath, 'r')
	} catch (error) {
		if (isEnoent(error)) return null
		throw error
	}
	try {
		const info = await file.stat()
		if (!info.isFile() || info.size < PLUXS3_FOOTER_BYTES) {
			throw new Error(`Corrupt Pluxel v1 local object: ${objectPath}`)
		}
		const footer = Buffer.allocUnsafe(PLUXS3_FOOTER_BYTES)
		await file.read(footer, 0, PLUXS3_FOOTER_BYTES, info.size - PLUXS3_FOOTER_BYTES)
		if (!footer.subarray(4).equals(PLUXS3_FOOTER_MAGIC)) {
			throw new Error(`Invalid Pluxel v1 local object footer: ${objectPath}`)
		}
		const headerLength = footer.readUInt32BE(0)
		if (headerLength === 0 || headerLength > PLUXS3_MAX_HEADER_BYTES) {
			throw new Error(`Invalid Pluxel v1 local object header length: ${objectPath}`)
		}
		const headerStart = info.size - PLUXS3_FOOTER_BYTES - headerLength
		if (headerStart < 0) {
			throw new Error(`Corrupt Pluxel v1 local object layout: ${objectPath}`)
		}
		const headerBytes = Buffer.allocUnsafe(headerLength)
		await file.read(headerBytes, 0, headerLength, headerStart)
		const parsed: unknown = JSON.parse(headerBytes.toString('utf8'))
		if (
			typeof parsed !== 'object' ||
			parsed === null ||
			Reflect.get(parsed, 'version') !== 1 ||
			Reflect.get(parsed, 'size') !== headerStart
		) {
			throw new Error(`Invalid Pluxel v1 local object metadata: ${objectPath}`)
		}
		const body = Buffer.allocUnsafe(readBody ? headerStart : 0)
		if (readBody && headerStart > 0) {
			await readExact(file, body)
		}
		const contentType = Reflect.get(parsed, 'contentType')
		const etag = Reflect.get(parsed, 'etag')
		return {
			body: new Uint8Array(body),
			contentType: typeof contentType === 'string' ? contentType : 'application/octet-stream',
			etag: typeof etag === 'string' ? etag : undefined,
		}
	} finally {
		await file.close().catch(() => {})
	}
}

function createPluxelStorageV1LocalBackend(rootDir: string, bucketName: string): StorageBackend {
	const objectsRoot = resolve(
		rootDir,
		'buckets',
		...encodePluxS3PathComponents(bucketName),
		'v1',
		'objects',
	)
	const objectPath = (key: string) =>
		resolve(objectsRoot, ...encodePluxS3PathComponents(key), '.object')

	return {
		async put() {
			throw new Error('Legacy Pluxel local storage fallback does not accept writes')
		},
		async get(key) {
			return readPluxelStorageV1Object(objectPath(key), true)
		},
		async delete(key) {
			await unlink(objectPath(key)).catch(ignoreEnoent)
		},
		async exists(key) {
			try {
				const target = objectPath(key)
				const info = await stat(target)
				return info.isFile() && (await readPluxelStorageV1Object(target, false)) !== null
			} catch (error) {
				if (isEnoent(error)) return false
				throw error
			}
		},
	}
}

export class RuntimeStorageManager {
	private readonly driver: RuntimeStorageDriverConfig
	private readonly primary: StorageBackend
	private readonly legacyFallbacks: readonly ActiveLegacyFallback[]

	constructor(driver: RuntimeStorageDriverConfig, options: RuntimeStorageManagerOptions = {}) {
		this.driver = driver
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
			if (fallback.type === 'pluxel-local') {
				const safeBucket = Buffer.from(fallback.bucketName ?? 'default', 'utf8').toString('hex')
				return {
					backend: createHashedLocalBackend(resolve(fallback.rootDir, 'forum-buckets', safeBucket)),
					plugins,
					readOnly,
				}
			}
			if (fallback.type === 'pluxel-storage-local') {
				return {
					backend: createPluxelStorageV1LocalBackend(
						resolve(fallback.rootDir),
						fallback.bucketName ?? 'default',
					),
					plugins,
					readOnly,
				}
			}
			return { backend: createS3Backend(fallback), plugins, readOnly }
		})
	}

	async ensureBucket(): Promise<boolean> {
		if (this.driver.type !== 's3' || !this.primary.ensureBucket) return false
		return this.primary.ensureBucket()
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

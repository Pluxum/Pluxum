import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryConfigStore } from '../src/config/store.ts'
import { resolveRuntimeStorage } from '../src/infra/legacy-storage.ts'
import { RuntimeStorageManager } from '../src/infra/storage.ts'
import { createKeyring, generateSecretKeyPair } from '../src/secrets/jwe.ts'
import { MemorySecretStore } from '../src/secrets/store.ts'

interface SimulatedObject {
	body: Buffer
	contentType: string
	etag: string
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
	return new Promise((resolveBody, rejectBody) => {
		const chunks: Buffer[] = []
		req.on('data', (chunk: Buffer) => chunks.push(chunk))
		req.on('end', () => resolveBody(Buffer.concat(chunks)))
		req.on('error', rejectBody)
	})
}

async function startSimulatedS3Server(options: { requireAuth?: boolean } = {}) {
	const objects = new Map<string, SimulatedObject>()
	const requests: Array<{ method: string; path: string; authorized: boolean }> = []

	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		void (async () => {
			const url = new URL(req.url ?? '/', 'http://127.0.0.1')
			const rawPath = decodeURIComponent(url.pathname).replace(/^\/+/, '')
			const authHeader = req.headers.authorization
			const authorized = typeof authHeader === 'string' && authHeader.startsWith('AWS4-HMAC-SHA256')
			requests.push({ method: req.method ?? 'GET', path: rawPath, authorized })

			if (options.requireAuth && !authorized) {
				res.writeHead(403, { 'content-type': 'text/plain' })
				res.end('Forbidden')
				return
			}

			// Bucket-level prefix `bucket/` -> strip first segment as bucket name.
			const slashIdx = rawPath.indexOf('/')
			const key = slashIdx === -1 ? '' : rawPath.slice(slashIdx + 1)

			if (req.method === 'HEAD' && !key) {
				res.writeHead(200)
				res.end()
				return
			}

			if (!key) {
				res.writeHead(400)
				res.end('Missing key')
				return
			}

			if (req.method === 'PUT') {
				const body = await readRequestBody(req)
				const contentType = req.headers['content-type'] ?? 'application/octet-stream'
				const etag = createHash('md5').update(body).digest('hex')
				objects.set(key, {
					body,
					contentType: Array.isArray(contentType) ? contentType[0]! : contentType,
					etag,
				})
				res.writeHead(200, { etag: `"${etag}"` })
				res.end()
				return
			}

			if (req.method === 'GET' || req.method === 'HEAD') {
				const found = objects.get(key)
				if (!found) {
					res.writeHead(404)
					res.end()
					return
				}
				res.writeHead(200, {
					'content-type': found.contentType,
					'content-length': String(found.body.byteLength),
					etag: `"${found.etag}"`,
				})
				if (req.method === 'HEAD') {
					res.end()
				} else {
					res.end(found.body)
				}
				return
			}

			if (req.method === 'DELETE') {
				objects.delete(key)
				res.writeHead(204)
				res.end()
				return
			}

			res.writeHead(405)
			res.end()
		})()
	})

	await new Promise<void>((resolveListen) => {
		server.listen(0, '127.0.0.1', () => resolveListen())
	})
	const addr = server.address()
	if (!addr || typeof addr === 'string') {
		throw new Error('Expected simulated S3 server to bind a TCP port')
	}
	const endpoint = `http://127.0.0.1:${addr.port}/synthetic-bucket`

	return {
		endpoint,
		objects,
		requests,
		seed(key: string, body: Uint8Array | string, contentType = 'application/octet-stream') {
			const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body)
			objects.set(key, {
				body: buf,
				contentType,
				etag: createHash('md5').update(buf).digest('hex'),
			})
		},
		async close() {
			await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
		},
	}
}

function encodePluxS3Components(value: string): string[] {
	const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
	const bytes = Buffer.from(value, 'utf8')
	let bits = 0
	let bitCount = 0
	let encoded = ''
	for (const byte of bytes) {
		bits = (bits << 8) | byte
		bitCount += 8
		while (bitCount >= 5) {
			bitCount -= 5
			encoded += alphabet[(bits >>> bitCount) & 31]
		}
	}
	if (bitCount > 0) encoded += alphabet[(bits << (5 - bitCount)) & 31]
	const out: string[] = []
	for (let i = 0; i < encoded.length; i += 100) out.push(encoded.slice(i, i + 100))
	return out
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop()!
		// oxlint-disable-next-line no-await-in-loop -- sequential test teardown
		await fn()
	}
})

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix))
	cleanups.push(() => rm(dir, { recursive: true, force: true }))
	return dir
}

describe('legacy S3 storage & object path compatibility', () => {
	it('reads and deletes legacy unprefixed S3 objects while writing new objects under plugin prefix', async () => {
		const sim = await startSimulatedS3Server({ requireAuth: true })
		cleanups.push(() => sim.close())

		sim.seed('avatars/u1/legacy.png', Buffer.from([1, 2, 3, 4]), 'image/png')
		sim.seed('attachments/a1/notes.txt', 'legacy-note', 'text/plain')

		const mgr = new RuntimeStorageManager(
			{
				type: 's3',
				endpoint: sim.endpoint,
				accessKeyId: 'test-access-key',
				secretAccessKey: 'test-secret-key',
				region: 'auto',
			},
			{
				legacyFallbacks: [{ type: 'unprefixed', plugins: ['attachments'] }],
			},
		)

		const attachments = mgr.forPlugin('attachments')
		const core = mgr.forPlugin('core')

		// Legacy unprefixed objects are readable only by `attachments`.
		expect(await attachments.exists('avatars/u1/legacy.png')).toBe(true)
		const legacyAvatar = await attachments.get('avatars/u1/legacy.png')
		expect(legacyAvatar?.contentType).toBe('image/png')
		expect([...(legacyAvatar?.body ?? [])]).toEqual([1, 2, 3, 4])
		expect(await core.get('avatars/u1/legacy.png')).toBeNull()

		// New writes always use the v2 `attachments/` prefix.
		await attachments.put('attachments/a2/fresh.txt', 'new-note', { contentType: 'text/plain' })
		expect(sim.objects.has('attachments/attachments/a2/fresh.txt')).toBe(true)
		expect(sim.objects.has('attachments/a2/fresh.txt')).toBe(false)
		const fresh = await attachments.get('attachments/a2/fresh.txt')
		expect(Buffer.from(fresh?.body ?? []).toString('utf8')).toBe('new-note')

		// Deleting a legacy key cleans up the unprefixed S3 object too.
		await attachments.delete('avatars/u1/legacy.png')
		expect(sim.objects.has('avatars/u1/legacy.png')).toBe(false)
		expect(await attachments.exists('avatars/u1/legacy.png')).toBe(false)
	})

	it('supports anonymous remote S3 and Pluxel legacy local bucket layouts', async () => {
		const sim = await startSimulatedS3Server({ requireAuth: false })
		cleanups.push(() => sim.close())
		sim.seed('attachments/a1/anon.txt', 'hello-anon', 'text/plain')

		const anonMgr = new RuntimeStorageManager(
			{ type: 's3', endpoint: sim.endpoint },
			{ legacyFallbacks: [{ type: 'unprefixed', plugins: ['attachments'] }] },
		)
		const anonObj = await anonMgr.forPlugin('attachments').get('attachments/a1/anon.txt')
		expect(Buffer.from(anonObj?.body ?? []).toString('utf8')).toBe('hello-anon')
		expect(sim.requests.some((r) => r.authorized)).toBe(false)

		// Synthesize both SimpleLocalS3Client (`forum-buckets/<hex>`) and LocalS3Client (`v1/objects/.object`).
		const legacyRoot = await makeTempDir('pluxum-legacy-local-')
		const v2Root = await makeTempDir('pluxum-v2-local-')

		const simpleKey = 'attachments/legacy-simple/doc.txt'
		const simpleDigest = createHash('sha256').update(simpleKey, 'utf8').digest('hex')
		const simpleDir = resolve(
			legacyRoot,
			'forum-buckets',
			Buffer.from('local', 'utf8').toString('hex'),
			simpleDigest.slice(0, 2),
		)
		await mkdir(simpleDir, { recursive: true })
		await writeFile(resolve(simpleDir, `${simpleDigest}.bin`), 'simple-legacy-bytes', 'utf8')
		await writeFile(
			resolve(simpleDir, `${simpleDigest}.json`),
			JSON.stringify({
				key: simpleKey,
				contentType: 'text/plain',
				etag: createHash('sha256').update('simple-legacy-bytes').digest('hex'),
				size: 19,
				lastModified: new Date().toISOString(),
			}),
		)

		const v1Key = 'avatars/u9/v1.png'
		const v1Payload = Buffer.from([9, 8, 7, 6])
		const v1ObjPath = resolve(
			legacyRoot,
			'buckets',
			...encodePluxS3Components('local'),
			'v1',
			'objects',
			...encodePluxS3Components(v1Key),
			'.object',
		)
		await mkdir(dirname(v1ObjPath), { recursive: true })
		const v1Header = Buffer.from(
			JSON.stringify({
				version: 1,
				key: v1Key,
				size: v1Payload.byteLength,
				contentType: 'image/png',
				etag: createHash('sha256').update(v1Payload).digest('hex'),
				lastModifiedMs: Date.now(),
				headers: {},
			}),
			'utf8',
		)
		const footer = Buffer.allocUnsafe(12)
		footer.writeUInt32BE(v1Header.byteLength, 0)
		Buffer.from('PLUXS301', 'ascii').copy(footer, 4)
		await writeFile(v1ObjPath, Buffer.concat([v1Payload, v1Header, footer]))

		const localMgr = new RuntimeStorageManager(
			{ type: 'local', rootDir: v2Root },
			{
				legacyFallbacks: [
					{
						type: 'pluxel-local',
						rootDir: legacyRoot,
						bucketName: 'local',
						plugins: ['attachments'],
					},
					{
						type: 'pluxel-storage-local',
						rootDir: legacyRoot,
						bucketName: 'local',
						plugins: ['attachments'],
					},
				],
			},
		)

		const storage = localMgr.forPlugin('attachments')
		expect(Buffer.from((await storage.get(simpleKey))?.body ?? []).toString('utf8')).toBe(
			'simple-legacy-bytes',
		)
		expect([...((await storage.get(v1Key))?.body ?? [])]).toEqual([9, 8, 7, 6])
		await storage.put('attachments/new/file.txt', 'v2-data', { contentType: 'text/plain' })
		expect(
			Buffer.from((await storage.get('attachments/new/file.txt'))?.body ?? []).toString('utf8'),
		).toBe('v2-data')
		await storage.delete(simpleKey)
		expect(await storage.exists(simpleKey)).toBe(false)
	})

	it('resolves S3_BUCKETS and migrated pluxum.config/pluxum.secrets storage wiring in priority order', async () => {
		const sim = await startSimulatedS3Server({ requireAuth: true })
		cleanups.push(() => sim.close())
		sim.seed('attachments/legacy/readme.md', '# Hello', 'text/markdown')

		const dataDir = await makeTempDir('pluxum-data-')
		const configStore = new MemoryConfigStore()
		const keyring = createKeyring([await generateSecretKeyPair('k1')], 'k1')
		const secretStore = new MemorySecretStore(keyring)

		await configStore.set('attachments', { bucketId: 'media' }, 0)
		await configStore.set(
			'storage',
			{
				buckets: [
					{
						id: 'default',
						backend: {
							type: 'local',
							rootDir: '.pluxel/s3',
							bucketName: 'local',
							syncWrites: true,
						},
					},
					{
						id: 'media',
						backend: {
							type: 'remote',
							endpoint: sim.endpoint,
							region: 'auto',
							credentials: { type: 'vault', namespace: 'forum-storage' },
						},
					},
				],
				activeBucketId: 'media',
				legacyObjectCompat: true,
			},
			0,
		)
		await secretStore.set(
			'storage',
			'forum-storage:s3.media.credentials',
			JSON.stringify({ accessKeyId: 'synth-id', secretAccessKey: 'synth-secret' }),
		)

		// 1. Migrated stored config + JWE secret resolves `media` bucket and reads unprefixed S3 objects.
		const fromStored = await resolveRuntimeStorage({
			dataDir,
			env: {},
			configStore,
			secretStore,
		})
		expect(fromStored.source).toBe('stored-config')
		expect(fromStored.activeBucketId).toBe('media')
		const legacyObj = await fromStored.manager
			.forPlugin('attachments')
			.get('attachments/legacy/readme.md')
		expect(Buffer.from(legacyObj?.body ?? []).toString('utf8')).toBe('# Hello')

		// 2. PLUXUM_STORAGE_S3_ENDPOINT overrides stored config while reusing stored Vault credentials if keys omitted.
		const fromEnvEndpoint = await resolveRuntimeStorage({
			dataDir,
			env: { PLUXUM_STORAGE_S3_ENDPOINT: sim.endpoint },
			configStore,
			secretStore,
		})
		expect(fromEnvEndpoint.source).toBe('env-s3')
		expect(
			Buffer.from(
				(await fromEnvEndpoint.manager.forPlugin('attachments').get('attachments/legacy/readme.md'))
					?.body ?? [],
			).toString('utf8'),
		).toBe('# Hello')

		// 3. PLUXUM_STORAGE_LEGACY_COMPAT=false disables unprefixed fallback.
		const noCompat = await resolveRuntimeStorage({
			dataDir,
			env: {
				PLUXUM_STORAGE_S3_ENDPOINT: sim.endpoint,
				PLUXUM_STORAGE_S3_ACCESS_KEY_ID: 'synth-id',
				PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY: 'synth-secret',
				PLUXUM_STORAGE_LEGACY_COMPAT: 'false',
			},
			configStore,
			secretStore,
		})
		expect(
			await noCompat.manager.forPlugin('attachments').get('attachments/legacy/readme.md'),
		).toBeNull()

		// 4. Legacy S3_BUCKETS env works when stored storage config is absent.
		const emptyConfigStore = new MemoryConfigStore()
		await emptyConfigStore.set('attachments', { bucketId: 'media' }, 0)
		const fromS3Buckets = await resolveRuntimeStorage({
			dataDir,
			env: {
				S3_BUCKETS: JSON.stringify([
					{
						id: 'media',
						backend: {
							type: 'remote',
							endpoint: sim.endpoint,
							region: 'us-east-1',
							credentials: { type: 'anonymous' },
						},
					},
				]),
			},
			configStore: emptyConfigStore,
			secretStore,
		})
		expect(fromS3Buckets.source).toBe('env-s3-buckets')
		expect(fromS3Buckets.driver).toMatchObject({
			type: 's3',
			endpoint: sim.endpoint,
			region: 'us-east-1',
		})
	})
})

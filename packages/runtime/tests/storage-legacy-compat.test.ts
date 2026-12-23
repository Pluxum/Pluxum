import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

	it('supports anonymous remote S3 with unprefixed fallback', async () => {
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
	})

	it('resolves stored pluxum.config/pluxum.secrets storage wiring in priority order', async () => {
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

		// 1. Stored config + JWE secret resolves `media` bucket and reads unprefixed S3 objects.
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

		// 3. `legacyObjectCompat: false` in stored config disables unprefixed fallback.
		await configStore.set(
			'storage',
			{
				buckets: [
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
				legacyObjectCompat: false,
			},
			1,
		)
		const noCompat = await resolveRuntimeStorage({
			dataDir,
			env: {
				PLUXUM_STORAGE_S3_ENDPOINT: sim.endpoint,
				PLUXUM_STORAGE_S3_ACCESS_KEY_ID: 'synth-id',
				PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY: 'synth-secret',
			},
			configStore,
			secretStore,
		})
		expect(
			await noCompat.manager.forPlugin('attachments').get('attachments/legacy/readme.md'),
		).toBeNull()
	})
})

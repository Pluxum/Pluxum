import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Authentication, ForumAuth } from '@pluxum/auth'
import { ForumApiPlugin } from '@pluxum/api'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import type { PostDto, ThreadDetailDto, ThreadDto } from '@pluxum/domain'
import { RuntimeStorageManager } from '@pluxum/runtime'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import {
	ATTACHMENTS_EXT_ID,
	ATTACHMENTS_MIGRATIONS_DIR,
	attachmentsTables,
	ForumAttachmentsPlugin,
	type AttachmentItem,
	type AvatarActionResult,
} from '../src'

// 1x1 transparent PNG
const TINY_PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
	'base64',
)

// 1x1 GIF89a
const TINY_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

/** Stand-in identity provider: the `x-test-user` header names the account a request acts as. */
class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const fake = {
			authenticate: (request: Request): Promise<Authentication> => {
				const userId = request.headers.get('x-test-user')
				return Promise.resolve(
					userId === null ? { status: 'guest' } : { status: 'authenticated', userId },
				)
			},
			allowsOrigin: () => true,
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what these routes call
		return fake as unknown as ForumAuth
	}
}

function client(harness: TestRuntimeHarness, userId: string) {
	const identity = { 'x-test-user': userId }
	const send = async (path: string, method: string, payload?: unknown) => {
		const response = await harness.request(`/api/forum${path}`, {
			method,
			headers: {
				...identity,
				...(payload === undefined ? {} : { 'content-type': 'application/json' }),
			},
			body: payload === undefined ? undefined : JSON.stringify(payload),
		})
		const text = await response.text()
		return { status: response.status, body: text ? JSON.parse(text) : undefined }
	}
	return {
		get: (path: string) => send(path, 'GET'),
		post: (path: string, payload: unknown) => send(path, 'POST', payload),
		patch: (path: string, payload: unknown) => send(path, 'PATCH', payload),
		rawGet: (path: string, headers: Record<string, string> = {}) =>
			harness.request(path, { headers: { ...identity, ...headers } }),
	}
}

async function start(storage?: RuntimeStorageManager) {
	const harness = await createTestRuntime(storage ? { storage } : undefined)
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumAttachmentsPlugin, {
		migrations: ATTACHMENTS_MIGRATIONS_DIR,
		initialConfig: {},
	})
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
	const adminUser = (
		await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
	).unwrap()
	;(await core.grantRole(adminUser.id, 'admin')).unwrap()
	const admin = await core.principalOf(adminUser.id)
	const alice = (await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })).unwrap()
	const bob = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()
	const category = (await core.createCategory(admin, { name: 'General' })).unwrap()
	return {
		harness,
		core,
		admin,
		alice,
		bob,
		category,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

describe('attachments', () => {
	it('uploads, serves, replaces and removes user avatars and enriches UserDto across the forum', async () => {
		await using forum = await start()
		const { harness, alice, bob } = forum
		const asAlice = client(harness, alice.id)
		const asBob = client(harness, bob.id)

		// Upload PNG avatar for Alice
		const uploaded = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/upload-avatar`, {
			filename: 'alice.png',
			contentType: 'image/png',
			dataBase64: TINY_PNG.toString('base64'),
		})
		expect(uploaded.status).toBe(200)
		const firstAvatar: AvatarActionResult = uploaded.body
		expect(firstAvatar.avatarUrl).toMatch(
			/^\/api\/forum\/ext\/forum-attachments\/files\/[0-9a-f-]{36}$/,
		)

		// Fetch binary avatar and verify headers + ETag 304
		const fileRes = await asAlice.rawGet(firstAvatar.avatarUrl!)
		expect(fileRes.status).toBe(200)
		expect(fileRes.headers.get('content-type')).toBe('image/png')
		expect(fileRes.headers.get('content-disposition')).toContain('inline')
		expect(fileRes.headers.get('x-content-type-options')).toBe('nosniff')
		expect(Buffer.from(await fileRes.arrayBuffer()).equals(TINY_PNG)).toBe(true)

		const etag = fileRes.headers.get('etag')!
		expect(etag).toBeTruthy()
		const cachedRes = await asAlice.rawGet(firstAvatar.avatarUrl!, { 'if-none-match': etag })
		expect(cachedRes.status).toBe(304)

		// Bob cannot change Alice's avatar
		expect(
			(
				await asBob.post(`/ext/${ATTACHMENTS_EXT_ID}/upload-avatar`, {
					userId: alice.id,
					dataBase64: TINY_GIF.toString('base64'),
				})
			).status,
		).toBe(403)

		// Replacing Alice's avatar removes the previous file
		const replaced = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/upload-avatar`, {
			filename: 'alice.gif',
			dataBase64: TINY_GIF.toString('base64'),
		})
		expect(replaced.status).toBe(200)
		const secondAvatar: AvatarActionResult = replaced.body
		expect(secondAvatar.avatarUrl).not.toBe(firstAvatar.avatarUrl)
		expect((await asAlice.rawGet(firstAvatar.avatarUrl!)).status).toBe(404)
		expect((await asAlice.rawGet(secondAvatar.avatarUrl!)).headers.get('content-type')).toBe(
			'image/gif',
		)

		// Deleting Alice's avatar removes the file and clears UserDto.ext
		const deleted = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/delete-avatar`, {})
		expect(deleted).toMatchObject({ status: 200, body: { avatarUrl: null } })
		expect((await asAlice.rawGet(secondAvatar.avatarUrl!)).status).toBe(404)
	})

	it('validates file types by magic bytes, serves non-images as attachments and syncs post attachments', async () => {
		await using forum = await start()
		const { harness, alice, category } = forum
		const asAlice = client(harness, alice.id)

		// Disguised HTML claiming to be image/png is rejected
		const disguised = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/upload`, {
			filename: 'evil.png',
			contentType: 'image/png',
			dataBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
		})
		expect(disguised.status).toBe(422)

		// SVG and HTML are rejected
		const svg = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/upload`, {
			filename: 'icon.svg',
			contentType: 'image/svg+xml',
			dataBase64: Buffer.from('<svg></svg>').toString('base64'),
		})
		expect(svg.status).toBe(422)

		// Upload a valid image and a valid text document
		const imgUpload = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/upload`, {
			filename: 'screenshot.png',
			contentType: 'image/png',
			dataBase64: TINY_PNG.toString('base64'),
		})
		expect(imgUpload.status).toBe(200)
		const imgItem: AttachmentItem = imgUpload.body
		expect(imgItem).toMatchObject({
			filename: 'screenshot.png',
			contentType: 'image/png',
			size: TINY_PNG.byteLength,
			isImage: true,
		})

		const docBytes = Buffer.from('# 附件说明\n内容', 'utf8')
		const docUpload = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/upload`, {
			filename: 'readme.md',
			contentType: 'text/markdown',
			dataBase64: docBytes.toString('base64'),
		})
		expect(docUpload.status).toBe(200)
		const docItem: AttachmentItem = docUpload.body
		expect(docItem).toMatchObject({
			filename: 'readme.md',
			contentType: 'text/markdown',
			size: docBytes.byteLength,
			isImage: false,
		})

		// Non-image files are served with Content-Disposition: attachment
		const docRes = await asAlice.rawGet(docItem.url)
		expect(docRes.status).toBe(200)
		expect(docRes.headers.get('content-disposition')).toContain('attachment;')
		expect(docRes.headers.get('x-content-type-options')).toBe('nosniff')
		expect(await docRes.text()).toBe('# 附件说明\n内容')

		// Creating a thread referencing both attachments links them to the opening post
		const created = await asAlice.post('/threads', {
			categoryId: category.id,
			title: '带附件的主题',
			body: `请看截图 ![截图](${imgItem.url}) 和文档 [说明](${docItem.url})`,
		})
		expect(created.status).toBe(201)
		const thread: ThreadDto = created.body

		const detail: ThreadDetailDto = (await asAlice.get(`/threads/${thread.id}`)).body
		const opening: PostDto = detail.posts.items[0]
		expect(opening.ext[ATTACHMENTS_EXT_ID]).toEqual({
			items: [imgItem, docItem],
		})

		// Editing the post to keep only the document updates the linked attachments
		const edited = await asAlice.patch(`/posts/${opening.id}`, {
			body: `只保留文档 [说明](${docItem.url})`,
		})
		expect(edited.status).toBe(200)
		const editedPost: PostDto = edited.body
		expect(editedPost.ext[ATTACHMENTS_EXT_ID]).toEqual({
			items: [docItem],
		})
	})

	it('denies attachment uploads when attachments.upload is revoked', async () => {
		await using forum = await start()
		const { harness, core, admin, alice } = forum
		;(
			await core.setRoleGrant(admin, 'member', {
				node: 'attachments.upload',
				categoryId: null,
				value: false,
			})
		).unwrap()
		const denied = await client(harness, alice.id).post(`/ext/${ATTACHMENTS_EXT_ID}/upload`, {
			filename: 'blocked.png',
			contentType: 'image/png',
			dataBase64: TINY_PNG.toString('base64'),
		})
		expect(denied.status).toBe(403)
	})

	it('reads legacy unprefixed S3 attachments/avatars, writes new ones under prefix, and deletes legacy avatars', async () => {
		const s3Objects = new Map<string, { body: Buffer; contentType: string; etag: string }>()
		const server = createServer((req: IncomingMessage, res: ServerResponse) => {
			void (async () => {
				const url = new URL(req.url ?? '/', 'http://127.0.0.1')
				const rawPath = decodeURIComponent(url.pathname).replace(/^\/+/, '')
				const slashIdx = rawPath.indexOf('/')
				const key = slashIdx === -1 ? '' : rawPath.slice(slashIdx + 1)

				if (req.method === 'PUT') {
					const chunks: Buffer[] = []
					for await (const chunk of req) chunks.push(Buffer.from(chunk))
					const body = Buffer.concat(chunks)
					const ct = req.headers['content-type']
					const etag = createHash('md5').update(body).digest('hex')
					s3Objects.set(key, {
						body,
						contentType: typeof ct === 'string' ? ct : 'application/octet-stream',
						etag,
					})
					res.writeHead(200, { etag: `"${etag}"` })
					res.end()
					return
				}

				if (req.method === 'GET' || req.method === 'HEAD') {
					const obj = s3Objects.get(key)
					if (!obj) {
						res.writeHead(404)
						res.end()
						return
					}
					res.writeHead(200, {
						'content-type': obj.contentType,
						'content-length': String(obj.body.byteLength),
						etag: `"${obj.etag}"`,
					})
					res.end(req.method === 'HEAD' ? undefined : obj.body)
					return
				}

				if (req.method === 'DELETE') {
					s3Objects.delete(key)
					res.writeHead(204)
					res.end()
					return
				}

				res.writeHead(405)
				res.end()
			})()
		})
		await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()))
		const addr = server.address()
		if (!addr || typeof addr === 'string') {
			throw new Error('Expected simulated S3 server to bind a TCP port')
		}
		const endpoint = `http://127.0.0.1:${addr.port}/forum-bucket`

		try {
			const storage = new RuntimeStorageManager(
				{
					type: 's3',
					endpoint,
					accessKeyId: 'synth-key',
					secretAccessKey: 'synth-secret',
					region: 'auto',
				},
				{
					legacyFallbacks: [{ type: 'unprefixed', plugins: ['attachments'] }],
				},
			)
			await using forum = await start(storage)
			const { harness, alice, category } = forum
			const asAlice = client(harness, alice.id)

			// Seed legacy unprefixed objects in the simulated S3 bucket + pre-cutover DB rows.
			const legacyAvatarId = randomUUID()
			const legacyAvatarKey = `avatars/${alice.id}/${legacyAvatarId}.png`
			s3Objects.set(legacyAvatarKey, {
				body: TINY_PNG,
				contentType: 'image/png',
				etag: 'legacy-avatar',
			})

			const legacyAttachmentId = randomUUID()
			const legacyAttachmentBytes = Buffer.from('legacy attachment payload', 'utf8')
			const legacyAttachmentKey = `attachments/${legacyAttachmentId}/legacy.txt`
			s3Objects.set(legacyAttachmentKey, {
				body: legacyAttachmentBytes,
				contentType: 'text/plain',
				etag: 'legacy-att',
			})

			const db = harness.db.drizzle(attachmentsTables)
			await db.insert(attachmentsTables.attachments).values([
				{
					id: legacyAvatarId,
					uploaderId: alice.id,
					purpose: 'avatar',
					objectKey: legacyAvatarKey,
					filename: 'legacy-avatar.png',
					contentType: 'image/png',
					size: TINY_PNG.byteLength,
					sha256: createHash('sha256').update(TINY_PNG).digest('hex'),
				},
				{
					id: legacyAttachmentId,
					uploaderId: alice.id,
					purpose: 'attachment',
					objectKey: legacyAttachmentKey,
					filename: 'legacy.txt',
					contentType: 'text/plain',
					size: legacyAttachmentBytes.byteLength,
					sha256: createHash('sha256').update(legacyAttachmentBytes).digest('hex'),
				},
			])
			await db
				.insert(attachmentsTables.userAvatars)
				.values({ userId: alice.id, attachmentId: legacyAvatarId })

			// 1. Legacy avatar & legacy attachment serve cleanly from unprefixed S3 paths.
			const avatarRes = await asAlice.rawGet(
				`/api/forum/ext/${ATTACHMENTS_EXT_ID}/files/${legacyAvatarId}`,
			)
			expect(avatarRes.status).toBe(200)
			expect(Buffer.from(await avatarRes.arrayBuffer()).equals(TINY_PNG)).toBe(true)

			const attRes = await asAlice.rawGet(
				`/api/forum/ext/${ATTACHMENTS_EXT_ID}/files/${legacyAttachmentId}`,
			)
			expect(attRes.status).toBe(200)
			expect(await attRes.text()).toBe('legacy attachment payload')

			// 2. Posting a thread referencing the legacy attachment enriches PostDto.ext.
			const threadRes = await asAlice.post('/threads', {
				categoryId: category.id,
				title: 'Legacy attachment thread',
				body: `Legacy [file](/api/forum/ext/${ATTACHMENTS_EXT_ID}/files/${legacyAttachmentId})`,
			})
			expect(threadRes.status).toBe(201)
			const detail: ThreadDetailDto = (await asAlice.get(`/threads/${threadRes.body.id}`)).body
			expect(detail.posts.items[0].ext[ATTACHMENTS_EXT_ID]).toMatchObject({
				items: [{ id: legacyAttachmentId, filename: 'legacy.txt' }],
			})

			// 3. New upload writes under `attachments/` prefix in S3 and reads back cleanly.
			const newUpload = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/upload`, {
				filename: 'fresh.md',
				contentType: 'text/markdown',
				dataBase64: Buffer.from('# Fresh', 'utf8').toString('base64'),
			})
			expect(newUpload.status).toBe(200)
			const newItem: AttachmentItem = newUpload.body
			expect(
				[...s3Objects.keys()].some((k) => k.startsWith(`attachments/attachments/${newItem.id}/`)),
			).toBe(true)
			expect((await asAlice.rawGet(newItem.url)).status).toBe(200)

			// 4. Replacing legacy avatar writes new prefixed object and deletes the old unprefixed one.
			const replaced = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/upload-avatar`, {
				filename: 'new.gif',
				dataBase64: TINY_GIF.toString('base64'),
			})
			expect(replaced.status).toBe(200)
			expect(s3Objects.has(legacyAvatarKey)).toBe(false)
			expect(
				[...s3Objects.keys()].some((k) => k.startsWith(`attachments/avatars/${alice.id}/`)),
			).toBe(true)
		} finally {
			await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
		}
	})

	it('reads legacy ForumStoragePlugin local bucket files while writing new files to v2 storageDir', async () => {
		const legacyRoot = await mkdtemp(join(tmpdir(), 'pluxum-att-legacy-local-'))
		const v2Root = await mkdtemp(join(tmpdir(), 'pluxum-att-v2-local-'))
		try {
			const legacyId = randomUUID()
			const legacyKey = `attachments/${legacyId}/old.txt`
			const legacyBytes = Buffer.from('from-pluxel-local', 'utf8')
			const digest = createHash('sha256').update(legacyKey, 'utf8').digest('hex')
			const bucketHex = Buffer.from('local', 'utf8').toString('hex')
			const dir = resolve(legacyRoot, 'forum-buckets', bucketHex, digest.slice(0, 2))
			await mkdir(dir, { recursive: true })
			await writeFile(resolve(dir, `${digest}.bin`), legacyBytes)
			await writeFile(
				resolve(dir, `${digest}.json`),
				JSON.stringify({
					key: legacyKey,
					contentType: 'text/plain',
					etag: createHash('sha256').update(legacyBytes).digest('hex'),
					size: legacyBytes.byteLength,
					lastModified: new Date().toISOString(),
				}),
			)

			const storage = new RuntimeStorageManager(
				{ type: 'local', rootDir: v2Root },
				{
					legacyFallbacks: [
						{
							type: 'pluxel-local',
							rootDir: legacyRoot,
							bucketName: 'local',
							plugins: ['attachments'],
						},
					],
				},
			)
			await using forum = await start(storage)
			const { harness, alice } = forum
			const asAlice = client(harness, alice.id)

			const db = harness.db.drizzle(attachmentsTables)
			await db.insert(attachmentsTables.attachments).values({
				id: legacyId,
				uploaderId: alice.id,
				purpose: 'attachment',
				objectKey: legacyKey,
				filename: 'old.txt',
				contentType: 'text/plain',
				size: legacyBytes.byteLength,
				sha256: createHash('sha256').update(legacyBytes).digest('hex'),
			})

			const res = await asAlice.rawGet(`/api/forum/ext/${ATTACHMENTS_EXT_ID}/files/${legacyId}`)
			expect(res.status).toBe(200)
			expect(await res.text()).toBe('from-pluxel-local')

			const uploaded = await asAlice.post(`/ext/${ATTACHMENTS_EXT_ID}/upload`, {
				filename: 'v2.txt',
				contentType: 'text/plain',
				dataBase64: Buffer.from('from-v2-local', 'utf8').toString('base64'),
			})
			expect(uploaded.status).toBe(200)
			expect(await (await asAlice.rawGet(uploaded.body.url)).text()).toBe('from-v2-local')
		} finally {
			await rm(legacyRoot, { recursive: true, force: true })
			await rm(v2Root, { recursive: true, force: true })
		}
	})
})

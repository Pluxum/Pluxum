import type { Authentication, ForumAuth } from '@pluxum/auth'
import { ForumApiPlugin } from '@pluxum/api'
import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import type { PostDto, ThreadDetailDto, ThreadDto } from '@pluxum/domain'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import {
	ATTACHMENTS_EXT_ID,
	ATTACHMENTS_MIGRATIONS_DIR,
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

async function start() {
	const harness = await createTestRuntime()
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
})

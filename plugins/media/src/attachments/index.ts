import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { failure, isEntityId, sniffRasterImage, type Principal } from '@pluxum/domain'
import type { ExtFileObject, ForumResult, PostAfterWriteEvent } from '@pluxum/core'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, asc, eq, inArray, isNull, lt, notExists, sql } from 'drizzle-orm'
import { z } from 'zod'
import { attachments, attachmentsTables, postAttachments, userAvatars } from './database.ts'

export { attachmentsSchema, attachmentsTables, type AttachmentsTables } from './database.ts'

const devMigrationsDir = resolve(import.meta.dirname, '../../migrations/attachments')
const distMigrationsDir = resolve(import.meta.dirname, '../migrations/attachments')
export const ATTACHMENTS_MIGRATIONS_DIR = existsSync(distMigrationsDir)
	? distMigrationsDir
	: devMigrationsDir

/** The extension's ID: key in `ext`, UI slot contributor ID and `/api/forum/ext/:extId` segment. */
export const ATTACHMENTS_EXT_ID = 'forum-attachments'

const MEBIBYTE = 1024 * 1024

/** Document types an admin may allow; raster images are always accepted (and checked by content). */
export const DOCUMENT_TYPES = [
	'application/pdf',
	'application/zip',
	'application/json',
	'text/plain',
	'text/markdown',
	'text/csv',
] as const
export type DocumentType = (typeof DOCUMENT_TYPES)[number]

const DOCUMENT_LABELS: Readonly<Record<DocumentType, string>> = {
	'application/pdf': 'PDF',
	'application/zip': 'ZIP',
	'application/json': 'JSON',
	'text/plain': 'TXT',
	'text/markdown': 'Markdown',
	'text/csv': 'CSV',
}

/** Hard ceilings: the upload actions accept base64 bodies only this large. */
const ATTACHMENT_CEILING_MIB = 20
const AVATAR_CEILING_MIB = 5
const UNREFERENCED_MAX_AGE_MS = 7 * 86_400_000
const DEFAULT_QUOTA_MIB = 500

const mebibytes = (fallback: number, ceiling: number, title: string, description: string) =>
	z
		.number()
		.min(0.1)
		.max(ceiling)
		.default(fallback)
		.meta({ title, description, 'x-ui': { step: 0.5 } })

export const ForumAttachmentsConfig = z.object({
	// Stored configs carry it; ignored by the single-bucket storage backend.
	bucketId: z
		.string()
		.regex(/^[a-z][a-z0-9._-]{0,63}$/)
		.default('default')
		.meta({
			title: '存储桶',
			description: '保留以兼容旧配置',
		}),
	quotaMiB: z.number().int().min(1).max(100_000).default(DEFAULT_QUOTA_MIB).meta({
		title: '每账号附件配额（MiB）',
		description: '超出后无法继续上传附件',
	}),
	attachmentMaxMiB: mebibytes(
		5,
		ATTACHMENT_CEILING_MIB,
		'附件大小上限（MiB）',
		`上限 ${ATTACHMENT_CEILING_MIB} MiB`,
	),
	avatarMaxMiB: mebibytes(
		2,
		AVATAR_CEILING_MIB,
		'头像大小上限（MiB）',
		`上限 ${AVATAR_CEILING_MIB} MiB`,
	),
	documentTypes: z
		.array(z.enum(DOCUMENT_TYPES))
		.default([...DOCUMENT_TYPES])
		.meta({
			title: '允许的文档类型',
			description: '图片始终允许',
			'x-ui': { enumLabels: DOCUMENT_LABELS, itemLabel: '类型', addLabel: '添加类型' },
		}),
})
export type ForumAttachmentsConfig = z.infer<typeof ForumAttachmentsConfig>

/** What the upload UI checks before sending a file; the actions enforce the same values. */
export const AttachmentLimits = z.object({
	attachmentMaxBytes: z.number().int().min(1),
	avatarMaxBytes: z.number().int().min(1),
	documentTypes: z.array(z.string()),
})
export type AttachmentLimits = z.infer<typeof AttachmentLimits>

function formatMebibytes(bytes: number): string {
	return `${Number((bytes / MEBIBYTE).toFixed(1))} MB`
}

export function attachmentFilePath(id: string): string {
	return `/api/forum/ext/${ATTACHMENTS_EXT_ID}/files/${id}`
}

export const UserAvatarSummary = z.object({
	avatarUrl: z.string(),
})
export type UserAvatarSummary = z.infer<typeof UserAvatarSummary>

export const AvatarActionResult = z.object({
	avatarUrl: z.string().nullable(),
})
export type AvatarActionResult = z.infer<typeof AvatarActionResult>

export const AttachmentItem = z.object({
	id: z.string(),
	url: z.string(),
	filename: z.string(),
	contentType: z.string(),
	size: z.number().int().min(1),
	isImage: z.boolean(),
})
export type AttachmentItem = z.infer<typeof AttachmentItem>

export const PostAttachmentsSummary = z.object({
	items: z.array(AttachmentItem),
})
export type PostAttachmentsSummary = z.infer<typeof PostAttachmentsSummary>

// Base64 of 5 MiB is ~6.99M chars; cap at 8M chars in schema before byte-level validation.
const UploadAvatarInput = z.object({
	userId: z.string().max(64).optional(),
	filename: z.string().max(120).optional(),
	contentType: z.string().max(64).optional(),
	dataBase64: z.string().max(Math.ceil((AVATAR_CEILING_MIB * MEBIBYTE * 4) / 3) + 4),
})

const DeleteAvatarInput = z.object({
	userId: z.string().max(64).optional(),
})

const UploadAttachmentInput = z.object({
	filename: z.string().max(120),
	contentType: z.string().max(64),
	dataBase64: z.string().max(Math.ceil((ATTACHMENT_CEILING_MIB * MEBIBYTE * 4) / 3) + 4),
})

const RASTER_IMAGES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif',
}

export { sniffRasterImage } from '@pluxum/domain'

function decodeBase64Payload(raw: string): Uint8Array | null {
	const trimmed = raw.trim()
	const payload = trimmed.startsWith('data:')
		? trimmed.slice(trimmed.indexOf(',') + 1).trim()
		: trimmed
	if (!payload || payload.length % 4 === 1 || /[^A-Za-z0-9+/=\s_-]/.test(payload)) {
		return null
	}
	try {
		const buffer = Buffer.from(payload, 'base64')
		return buffer.byteLength > 0 ? new Uint8Array(buffer) : null
	} catch {
		return null
	}
}

function sanitizeFilename(input: string, fallback: string): string {
	const cleaned = input
		.replaceAll(/[\p{Cc}/\\<>:"|?*]/gu, '')
		.trim()
		.replaceAll(/\s+/g, ' ')
	if (!cleaned) return fallback
	return Array.from(cleaned).slice(0, 100).join('')
}

function safeKeySegment(filename: string): string {
	const safe = filename.replaceAll(/[^A-Za-z0-9._-]/g, '_').slice(0, 64)
	return safe || 'file'
}

/** Handles DB rows whose `objectKey` already had `attachments/` prepended before cutover fallback. */
function stripLegacyAttachmentsPrefix(objectKey: string): string | null {
	if (
		objectKey.startsWith('attachments/avatars/') ||
		objectKey.startsWith('attachments/attachments/')
	) {
		return objectKey.slice('attachments/'.length)
	}
	return null
}

const FILE_REF_PATTERN =
	/\/api\/forum\/ext\/forum-attachments\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi

export function extractAttachmentIds(body: string): string[] {
	const found: string[] = []
	const seen = new Set<string>()
	for (const match of body.matchAll(FILE_REF_PATTERN)) {
		const id = match[1]?.toLowerCase()
		if (id && !seen.has(id)) {
			seen.add(id)
			found.push(id)
		}
	}
	return found
}

/**
 * Avatars and post attachments, stored in `ctx.storage`.
 *
 * Stopping this plugin withdraws:
 * - the `user` and `post` entity extensions (avatars revert to monograms, post attachment cards disappear);
 * - the `user.profile.tabs`, `composer.toolbar` and `post.footer` UI slots;
 * - the `/api/forum/ext/forum-attachments/*` upload actions and file serving endpoint.
 */
export class ForumAttachmentsPlugin extends definePlugin({
	id: 'attachments',
	inject: ['forum', 'api'],
	config: ForumAttachmentsConfig,
	database: attachmentsTables,
}) {
	private backfillComplete = false
	private disposed = false

	override async setup(): Promise<void> {
		this.disposed = false
		this.ctx.onDispose(() => {
			this.disposed = true
		})
		// A removed account's avatar goes; its uploads stay in the posts, as Ghost's.
		this.forum.registerUserRemoval({
			id: `${ATTACHMENTS_EXT_ID}.removal`,
			remove: async ({ userId, ghostId }) => {
				await this.dropAvatar(userId)
				await this.ctx.db
					.update(attachments)
					.set({ uploaderId: ghostId })
					.where(eq(attachments.uploaderId, userId))
			},
		})
		this.forum.registerPermissions({
			id: ATTACHMENTS_EXT_ID,
			label: '附件',
			nodes: [
				{
					node: 'attachments.upload',
					label: '上传帖子附件',
					description: '在帖子中上传图片和文件',
					default: 'member',
					contextual: false,
				},
			],
		})
		this.forum.registerEntityExtension({
			id: ATTACHMENTS_EXT_ID,
			entity: 'user',
			load: (userIds) => this.userAvatarsOf(userIds),
		})
		this.forum.registerEntityExtension({
			id: ATTACHMENTS_EXT_ID,
			entity: 'post',
			load: (postIds) => this.postAttachmentsOf(postIds),
		})
		this.forum.registerUiSlots({
			id: ATTACHMENTS_EXT_ID,
			slots: ['user.profile.tabs', 'composer.toolbar', 'post.footer'],
		})
		this.forum.registerPostHook({
			id: `${ATTACHMENTS_EXT_ID}.posts`,
			afterWrite: (event) => this.onPostAfterWrite(event),
		})
		this.api.registerExtFile({
			extId: ATTACHMENTS_EXT_ID,
			read: ({ principal, fileId, ifNoneMatch }) => this.readFile(principal, fileId, ifNoneMatch),
		})
		this.api.registerExtAction({
			extId: ATTACHMENTS_EXT_ID,
			action: 'upload-avatar',
			method: 'POST',
			login: true,
			rate: { limit: 30, windowSeconds: 60, bucket: 'uploads' },
			input: UploadAvatarInput,
			output: AvatarActionResult,
			handle: ({ principal, input }) => this.uploadAvatar(principal, input),
		})
		this.api.registerExtAction({
			extId: ATTACHMENTS_EXT_ID,
			action: 'delete-avatar',
			method: 'POST',
			login: true,
			input: DeleteAvatarInput,
			output: AvatarActionResult,
			handle: ({ principal, input }) => this.deleteAvatar(principal, input.userId),
		})
		this.api.registerExtAction({
			extId: ATTACHMENTS_EXT_ID,
			action: 'limits',
			method: 'GET',
			login: false,
			input: z.object({}),
			output: AttachmentLimits,
			handle: async () => Result.ok(this.limits()),
		})
		this.api.registerExtAction({
			extId: ATTACHMENTS_EXT_ID,
			action: 'upload',
			method: 'POST',
			login: true,
			rate: { limit: 30, windowSeconds: 60, bucket: 'uploads' },
			input: UploadAttachmentInput,
			output: AttachmentItem,
			handle: ({ principal, input }) => this.uploadAttachment(principal, input),
		})

		await this.ctx.jobs.every('6h', 'cleanup-unreferenced-attachments', () =>
			this.cleanupUnreferenced(),
		)
		void this.backfillPostReferences().catch((error: unknown) => {
			this.ctx.log.warn('attachment reference backfill failed', { error })
		})
	}

	/** Current upload limits, in bytes. */
	private limits(): AttachmentLimits {
		const config = this.ctx.config
		return {
			attachmentMaxBytes: Math.floor(config.attachmentMaxMiB * MEBIBYTE),
			avatarMaxBytes: Math.floor(config.avatarMaxMiB * MEBIBYTE),
			documentTypes: [...config.documentTypes],
		}
	}

	/** Batch-loads avatar URLs for the given user IDs in a single query. */
	private async userAvatarsOf(userIds: readonly string[]): Promise<Map<string, UserAvatarSummary>> {
		const out = new Map<string, UserAvatarSummary>()
		if (userIds.length === 0) return out
		const rows = await this.ctx.db
			.select({
				userId: userAvatars.userId,
				attachmentId: userAvatars.attachmentId,
			})
			.from(userAvatars)
			.where(inArray(userAvatars.userId, [...userIds]))
		for (const row of rows) {
			out.set(row.userId, { avatarUrl: attachmentFilePath(row.attachmentId) })
		}
		return out
	}

	/** Batch-loads linked attachments for the given post IDs in a single query. */
	private async postAttachmentsOf(
		postIds: readonly string[],
	): Promise<Map<string, PostAttachmentsSummary>> {
		const out = new Map<string, PostAttachmentsSummary>()
		if (postIds.length === 0) return out
		const rows = await this.ctx.db
			.select({
				postId: postAttachments.postId,
				id: attachments.id,
				filename: attachments.filename,
				contentType: attachments.contentType,
				size: attachments.size,
			})
			.from(postAttachments)
			.innerJoin(attachments, eq(attachments.id, postAttachments.attachmentId))
			.where(inArray(postAttachments.postId, [...postIds]))
			.orderBy(asc(postAttachments.position), asc(attachments.createdAt))
		for (const row of rows) {
			const group = out.get(row.postId) ?? { items: [] }
			group.items.push({
				id: row.id,
				url: attachmentFilePath(row.id),
				filename: row.filename,
				contentType: row.contentType,
				size: row.size,
				isImage: RASTER_IMAGES.has(row.contentType),
			})
			out.set(row.postId, group)
		}
		return out
	}

	/** Sets a user's avatar, replacing and cleaning up any previous avatar. */
	private async uploadAvatar(
		principal: Principal,
		input: z.infer<typeof UploadAvatarInput>,
	): Promise<ForumResult<AvatarActionResult>> {
		const actorId = principal.userId
		if (actorId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const targetUserId = input.userId ?? actorId
		if (!isEntityId(targetUserId))
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		if (!this.forum.can(principal, 'user.edit', { userId: targetUserId })) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		const targetUser = await this.forum.getUser(targetUserId, principal)
		if (targetUser.isErr()) return Result.err(targetUser.error)

		const bytes = decodeBase64Payload(input.dataBase64)
		if (!bytes) return Result.err(failure('invalid', 'upload.avatar_unreadable'))
		const { avatarMaxBytes } = this.limits()
		if (bytes.byteLength > avatarMaxBytes) {
			return Result.err(
				failure('invalid', 'upload.avatar_too_large', { limit: formatMebibytes(avatarMaxBytes) }),
			)
		}
		const sniffed = sniffRasterImage(bytes)
		if (!sniffed) {
			return Result.err(failure('invalid', 'upload.avatar_type'))
		}

		const id = randomUUID()
		const ext = IMAGE_EXTENSIONS[sniffed] ?? 'bin'
		const filename = sanitizeFilename(input.filename ?? `avatar.${ext}`, `avatar.${ext}`)
		const objectKey = `avatars/${targetUserId}/${id}.${ext}`
		const sha256 = createHash('sha256').update(bytes).digest('hex')

		await this.ctx.storage.put(objectKey, bytes, { contentType: sniffed })

		let previousObjectKey: string | undefined
		try {
			previousObjectKey = await this.ctx.db.transaction(async (tx) => {
				const [existing] = await tx
					.select({
						attachmentId: userAvatars.attachmentId,
						objectKey: attachments.objectKey,
					})
					.from(userAvatars)
					.innerJoin(attachments, eq(attachments.id, userAvatars.attachmentId))
					.where(eq(userAvatars.userId, targetUserId))

				await tx.insert(attachments).values({
					id,
					uploaderId: actorId,
					purpose: 'avatar',
					objectKey,
					filename,
					contentType: sniffed,
					size: bytes.byteLength,
					sha256,
				})
				await tx
					.insert(userAvatars)
					.values({ userId: targetUserId, attachmentId: id })
					.onConflictDoUpdate({
						target: userAvatars.userId,
						set: { attachmentId: id, updatedAt: new Date() },
					})

				if (existing) {
					await tx.delete(attachments).where(eq(attachments.id, existing.attachmentId))
				}
				return existing?.objectKey
			})
		} catch (error) {
			await this.ctx.storage.delete(objectKey).catch(() => {})
			throw error
		}

		if (previousObjectKey) {
			await this.deleteStoredObject(previousObjectKey)
		}

		return Result.ok({ avatarUrl: attachmentFilePath(id) })
	}

	/** Removes a user's custom avatar so their profile reverts to the monogram. */
	private async deleteAvatar(
		principal: Principal,
		requestedUserId?: string,
	): Promise<ForumResult<AvatarActionResult>> {
		const actorId = principal.userId
		if (actorId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const targetUserId = requestedUserId ?? actorId
		if (!isEntityId(targetUserId))
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		if (!this.forum.can(principal, 'user.edit', { userId: targetUserId })) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}

		await this.dropAvatar(targetUserId)
		return Result.ok({ avatarUrl: null })
	}

	/** Deletes a user's avatar row, its attachment and the stored image, if there is one. */
	private async dropAvatar(userId: string): Promise<void> {
		const removed = await this.ctx.db.transaction(async (tx) => {
			const [existing] = await tx
				.select({
					attachmentId: userAvatars.attachmentId,
					objectKey: attachments.objectKey,
				})
				.from(userAvatars)
				.innerJoin(attachments, eq(attachments.id, userAvatars.attachmentId))
				.where(eq(userAvatars.userId, userId))
			if (!existing) return undefined
			await tx.delete(userAvatars).where(eq(userAvatars.userId, userId))
			await tx.delete(attachments).where(eq(attachments.id, existing.attachmentId))
			return existing.objectKey
		})
		if (removed) {
			await this.deleteStoredObject(removed)
		}
	}

	/** Uploads a post attachment (image or allowed document) and returns its reference DTO. */
	private async uploadAttachment(
		principal: Principal,
		input: z.infer<typeof UploadAttachmentInput>,
	): Promise<ForumResult<AttachmentItem>> {
		const uploaderId = principal.userId
		if (uploaderId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!this.forum.can(principal, 'attachments.upload')) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}

		const bytes = decodeBase64Payload(input.dataBase64)
		if (!bytes) return Result.err(failure('invalid', 'upload.file_unreadable'))
		const limits = this.limits()
		if (bytes.byteLength > limits.attachmentMaxBytes) {
			return Result.err(
				failure('invalid', 'upload.file_too_large', {
					limit: formatMebibytes(limits.attachmentMaxBytes),
				}),
			)
		}
		const quotaBytes = this.ctx.config.quotaMiB * MEBIBYTE
		const [usageRow] = await this.ctx.db
			.select({ total: sql<number>`coalesce(sum(${attachments.size}), 0)::bigint` })
			.from(attachments)
			.where(and(eq(attachments.uploaderId, uploaderId), eq(attachments.purpose, 'attachment')))
		if (Number(usageRow?.total ?? 0) + bytes.byteLength > quotaBytes) {
			return Result.err(
				failure('forbidden', 'quota.reached', {
					what: 'attachments',
					max: this.ctx.config.quotaMiB,
				}),
			)
		}

		const requestedType = input.contentType.trim().toLowerCase()
		const sniffedImage = sniffRasterImage(bytes)
		let contentType: string
		if (sniffedImage !== null) {
			contentType = sniffedImage
		} else if (RASTER_IMAGES.has(requestedType)) {
			return Result.err(failure('invalid', 'upload.image_mismatch'))
		} else if (limits.documentTypes.includes(requestedType)) {
			if (
				(requestedType.startsWith('text/') || requestedType === 'application/json') &&
				bytes.includes(0)
			) {
				return Result.err(failure('invalid', 'upload.binary_text'))
			}
			contentType = requestedType
		} else {
			const allowed = [
				'PNG/JPEG/WebP/GIF',
				...this.ctx.config.documentTypes.map((type) => DOCUMENT_LABELS[type]),
			]
			return Result.err(failure('invalid', 'upload.type_unsupported', { types: allowed.join(',') }))
		}

		const id = randomUUID()
		const filename = sanitizeFilename(input.filename, `attachment-${id.slice(0, 8)}`)
		const objectKey = `attachments/${id}/${safeKeySegment(filename)}`
		const sha256 = createHash('sha256').update(bytes).digest('hex')

		await this.ctx.storage.put(objectKey, bytes, { contentType })

		try {
			await this.ctx.db.insert(attachments).values({
				id,
				uploaderId,
				purpose: 'attachment',
				objectKey,
				filename,
				contentType,
				size: bytes.byteLength,
				sha256,
			})
		} catch (error) {
			await this.ctx.storage.delete(objectKey).catch(() => {})
			throw error
		}

		return Result.ok({
			id,
			url: attachmentFilePath(id),
			filename,
			contentType,
			size: bytes.byteLength,
			isImage: RASTER_IMAGES.has(contentType),
		})
	}

	private async readStoredObject(objectKey: string) {
		const normalized = objectKey.replace(/^\/+/, '')
		const direct = await this.ctx.storage.get(normalized)
		if (direct) return direct
		const stripped = stripLegacyAttachmentsPrefix(normalized)
		if (!stripped) return null
		return this.ctx.storage.get(stripped)
	}

	private async deleteStoredObject(objectKey: string): Promise<void> {
		const normalized = objectKey.replace(/^\/+/, '')
		await this.ctx.storage.delete(normalized).catch(() => {})
		const stripped = stripLegacyAttachmentsPrefix(normalized)
		if (stripped) {
			await this.ctx.storage.delete(stripped).catch(() => {})
		}
	}

	private async canViewAttachment(
		principal: Principal,
		row: typeof attachments.$inferSelect,
	): Promise<boolean> {
		if (row.purpose === 'avatar') return true
		if (principal.userId !== null && principal.userId === row.uploaderId) return true
		const refs = await this.ctx.db
			.select({ postId: postAttachments.postId })
			.from(postAttachments)
			.where(eq(postAttachments.attachmentId, row.id))
		if (refs.length === 0) {
			// Before the startup reference backfill finishes, preserve reads of older unindexed files.
			return !this.backfillComplete
		}
		for (const ref of refs) {
			// oxlint-disable-next-line no-await-in-loop -- stop at the first visible post.
			const located = await this.forum.locatePost(principal, ref.postId)
			if (located.isOk()) return true
		}
		return false
	}

	/** Reads an attachment or avatar from storage for `GET /api/forum/ext/forum-attachments/files/:id`. */
	private async readFile(
		principal: Principal,
		fileId: string,
		ifNoneMatch?: string | null,
	): Promise<ForumResult<ExtFileObject | 'not_modified'>> {
		if (!isEntityId(fileId))
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'file' }))
		const [row] = await this.ctx.db.select().from(attachments).where(eq(attachments.id, fileId))
		if (!row) return Result.err(failure('not_found', 'entity.not_found', { entity: 'file' }))
		if (!(await this.canViewAttachment(principal, row))) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'file' }))
		}

		const etag = `"${row.sha256}"`
		if (
			ifNoneMatch &&
			ifNoneMatch
				.split(',')
				.map((part) => part.trim().replace(/^W\//, ''))
				.includes(etag)
		) {
			return Result.ok('not_modified')
		}

		const stored = await this.readStoredObject(row.objectKey)
		if (!stored) return Result.err(failure('not_found', 'entity.not_found', { entity: 'file' }))

		return Result.ok({
			// A copy: the file response wants bytes on a plain `ArrayBuffer`.
			body: new Uint8Array(stored.body),
			contentType: row.contentType,
			size: row.size,
			filename: row.filename,
			etag,
			immutable: row.purpose === 'avatar',
		})
	}

	private async backfillPostReferences(): Promise<void> {
		let afterPostId: string | undefined
		while (!this.disposed) {
			// oxlint-disable-next-line no-await-in-loop -- paginated backfill.
			const page = await this.forum.listIndexablePosts({ afterPostId, limit: 200 })
			if (page.length === 0) break
			for (const post of page) {
				const ids = extractAttachmentIds(post.body)
				if (ids.length > 0) {
					// oxlint-disable-next-line no-await-in-loop -- sequential writes keep DB load light.
					await this.syncPostAttachments(post.postId, ids)
				}
			}
			afterPostId = page.at(-1)?.postId
			if (page.length < 200) break
		}
		if (!this.disposed) this.backfillComplete = true
	}

	private async cleanupUnreferenced(): Promise<void> {
		if (!this.backfillComplete || this.disposed) return
		const cutoff = new Date(Date.now() - UNREFERENCED_MAX_AGE_MS)
		const stale = await this.ctx.db
			.select({ id: attachments.id, objectKey: attachments.objectKey })
			.from(attachments)
			.where(
				and(
					eq(attachments.purpose, 'attachment'),
					lt(attachments.createdAt, cutoff),
					notExists(
						this.ctx.db
							.select({ one: sql`1` })
							.from(postAttachments)
							.where(eq(postAttachments.attachmentId, attachments.id)),
					),
					isNull(
						this.ctx.db
							.select({ id: userAvatars.attachmentId })
							.from(userAvatars)
							.where(eq(userAvatars.attachmentId, attachments.id))
							.limit(1),
					),
				),
			)
			.limit(200)
		for (const item of stale) {
			// oxlint-disable-next-line no-await-in-loop -- delete row and object together.
			await this.ctx.db.delete(attachments).where(eq(attachments.id, item.id))
			// oxlint-disable-next-line no-await-in-loop -- see above.
			await this.deleteStoredObject(item.objectKey)
		}
	}

	private async onPostAfterWrite(event: PostAfterWriteEvent): Promise<void> {
		if (
			event.kind === 'thread.created' ||
			event.kind === 'post.created' ||
			event.kind === 'post.updated'
		) {
			const ids = extractAttachmentIds(event.body)
			await this.syncPostAttachments(event.postId, ids)
			return
		}
		if (event.kind === 'post.deleted') {
			await this.ctx.db.delete(postAttachments).where(eq(postAttachments.postId, event.postId))
		}
	}

	private async syncPostAttachments(
		postId: string,
		attachmentIds: readonly string[],
	): Promise<void> {
		await this.ctx.db.transaction(async (tx) => {
			await tx.delete(postAttachments).where(eq(postAttachments.postId, postId))
			if (attachmentIds.length === 0) return
			const existing = await tx
				.select({ id: attachments.id })
				.from(attachments)
				.where(
					and(inArray(attachments.id, [...attachmentIds]), eq(attachments.purpose, 'attachment')),
				)
			const validIds = new Set(existing.map((row) => row.id))
			const ordered = attachmentIds.filter((id) => validIds.has(id))
			if (ordered.length === 0) return
			await tx.insert(postAttachments).values(
				ordered.map((attachmentId, position) => ({
					postId,
					attachmentId,
					position,
				})),
			)
		})
	}
}

export default ForumAttachmentsPlugin

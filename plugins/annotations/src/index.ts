import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { ForumApiService } from '@pluxum/api'
import type { ForumResult, PostAfterWriteEvent } from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import {
	failure,
	isEntityId,
	noticeDetail,
	type ForumNotification,
	type NoticeDetail,
	type Principal,
	type UserDto,
} from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { annotations, annotationsTables } from './database.ts'

export { annotationsSchema, annotationsTables, type AnnotationsTables } from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const ANNOTATIONS_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')

export const ANNOTATIONS_EXT_ID = 'forum-annotations'
export const ANNOTATIONS_POST_HOOK_ID = 'forum-annotations.sync'

export const QUOTE_TEXT_MAX = 300
export const ANNOTATION_BODY_MAX = 1000

const AuthorDto = z.object({
	id: z.string(),
	handle: z.string(),
	displayName: z.string(),
})

const ANONYMOUS_AUTHOR = { id: '', handle: '', displayName: '匿名成员' }

export const AnnotationDto = z.object({
	id: z.string(),
	threadId: z.string(),
	postId: z.string(),
	quoteText: z.string(),
	prefix: z.string(),
	suffix: z.string(),
	body: z.string(),
	author: AuthorDto.nullable(),
	createdAt: z.string(),
	canDelete: z.boolean(),
})
export type AnnotationDto = z.infer<typeof AnnotationDto>

export const AnnotationList = z.object({
	items: z.array(AnnotationDto),
})
export type AnnotationList = z.infer<typeof AnnotationList>

const ListInput = z.object({ threadId: z.string().max(64) })

const CreateInput = z.object({
	postId: z.string().max(64),
	quoteText: z.string().min(1).max(QUOTE_TEXT_MAX),
	prefix: z.string().max(64).optional(),
	suffix: z.string().max(64).optional(),
	body: z.string().min(1).max(ANNOTATION_BODY_MAX),
})

const DeleteInput = z.object({ id: z.string().max(64) })
const DeleteOutput = z.object({ id: z.string(), deleted: z.boolean() })

function normalizeText(value: string): string {
	return value
		.replaceAll(/```[\s\S]*?```|~~~[\s\S]*?~~~/gu, (block) => block.replaceAll(/```|~~~/gu, ' '))
		.replaceAll(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
		.replaceAll(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
		.replaceAll(/[`*_~>#|]/gu, '')
		.replaceAll(/\s+/gu, ' ')
		.trim()
}

export function quoteMatchesPost(postBody: string, quoteText: string): boolean {
	const needle = normalizeText(quoteText)
	if (needle === '') return false
	const haystack = normalizeText(postBody)
	if (haystack.includes(needle)) return true
	// Also compare raw whitespace-collapsed text for code or punctuation-rich spans.
	return postBody.replaceAll(/\s+/gu, ' ').includes(quoteText.replaceAll(/\s+/gu, ' ').trim())
}

function annotationNoticeId(annotationId: string): string {
	const hex = createHash('sha256').update(`annotated:${annotationId}`).digest('hex')
	const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function noticeFields(
	detail: NoticeDetail,
): Pick<ForumNotification, 'title' | 'titleKey' | 'titleParams'> {
	return { title: detail.title, titleKey: detail.key, titleParams: detail.params }
}

/**
 * Inline text-selection annotations on posts (划词评论).
 * Stores quote anchor + comment, verifies quote matches source post, attaches per-post counts,
 * notifies post authors, and syncs soft deletes on post/thread deletion.
 */
export class ForumAnnotationsPlugin extends definePlugin({
	id: 'annotations',
	inject: ['forum', 'api'],
	database: annotationsTables,
}) {
	override setup(): void {
		const forum: ForumApi = this.forum
		const api: ForumApiService = this.api

		forum.registerUserRemoval({
			id: `${ANNOTATIONS_EXT_ID}.removal`,
			remove: async ({ userId, ghostId }) => {
				await this.ctx.db
					.update(annotations)
					.set({ authorId: ghostId })
					.where(eq(annotations.authorId, userId))
			},
		})
		forum.registerEntityExtension({
			id: ANNOTATIONS_EXT_ID,
			entity: 'post',
			load: (postIds) => this.postCounts(postIds),
		})
		forum.registerUiSlots({
			id: ANNOTATIONS_EXT_ID,
			slots: ['post.footer', 'thread.view'],
		})
		forum.registerPostHook({
			id: ANNOTATIONS_POST_HOOK_ID,
			afterWrite: (event) => this.sync(event),
		})

		api.registerExtAction({
			extId: ANNOTATIONS_EXT_ID,
			action: 'list',
			method: 'GET',
			login: false,
			input: ListInput,
			output: AnnotationList,
			handle: ({ principal, input }) => this.listByThread(principal, input.threadId),
		})
		api.registerExtAction({
			extId: ANNOTATIONS_EXT_ID,
			action: 'create',
			method: 'POST',
			login: true,
			input: CreateInput,
			output: AnnotationDto,
			handle: ({ principal, input }) => this.create(principal, input),
		})
		api.registerExtAction({
			extId: ANNOTATIONS_EXT_ID,
			action: 'delete',
			method: 'POST',
			login: true,
			input: DeleteInput,
			output: DeleteOutput,
			handle: ({ principal, input }) => this.remove(principal, input.id),
		})
	}

	async postCounts(postIds: readonly string[]): Promise<Map<string, Readonly<{ count: number }>>> {
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.ctx.db
			.select({ postId: annotations.postId, value: count() })
			.from(annotations)
			.where(and(inArray(annotations.postId, ids), isNull(annotations.deletedAt)))
			.groupBy(annotations.postId)
		return new Map(rows.map((row) => [row.postId, { count: row.value }]))
	}

	async listByThread(
		principal: Principal,
		threadRef: string,
	): Promise<ForumResult<AnnotationList>> {
		const located = await this.forum.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		const rows = await this.ctx.db
			.select()
			.from(annotations)
			.where(and(eq(annotations.threadId, located.value.threadId), isNull(annotations.deletedAt)))
			.orderBy(asc(annotations.createdAt))
		// In an anonymous thread readers see whose notes they are only for their own.
		const anonymous = (await this.forum.anonymousThreadIds([located.value.threadId])).size > 0
		const authors = await this.loadAuthors(
			rows.map((row) => row.authorId).filter((id) => !anonymous || id === principal.userId),
		)
		const canModerate = this.forum.can(principal, 'post.delete', located.value.resource)
		return Result.ok({
			items: rows.map((row) => ({
				id: row.id,
				threadId: row.threadId,
				postId: row.postId,
				quoteText: row.quoteText,
				prefix: row.prefix,
				suffix: row.suffix,
				body: row.body,
				author:
					anonymous && row.authorId !== principal.userId
						? ANONYMOUS_AUTHOR
						: (authors.get(row.authorId) ?? null),
				createdAt: row.createdAt.toISOString(),
				canDelete: principal.userId !== null && (row.authorId === principal.userId || canModerate),
			})),
		})
	}

	async create(
		principal: Principal,
		input: z.infer<typeof CreateInput>,
	): Promise<ForumResult<AnnotationDto>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locatePost(principal, input.postId)
		if (located.isErr()) return Result.err(located.error)
		const post = located.value
		if (!this.forum.can(principal, 'post.create', post.resource)) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		const quoteText = input.quoteText.trim()
		if (quoteText === '') {
			return Result.err(failure('invalid', 'field.empty', { field: 'annotation_quote' }))
		}
		if (Array.from(quoteText).length > QUOTE_TEXT_MAX) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'annotation_quote', max: QUOTE_TEXT_MAX }),
			)
		}
		const body = input.body.trim()
		if (body === '') {
			return Result.err(failure('invalid', 'field.empty', { field: 'annotation_body' }))
		}
		if (Array.from(body).length > ANNOTATION_BODY_MAX) {
			return Result.err(
				failure('invalid', 'field.too_long', {
					field: 'annotation_body',
					max: ANNOTATION_BODY_MAX,
				}),
			)
		}
		if (!quoteMatchesPost(post.body, quoteText)) {
			return Result.err(failure('invalid', 'annotations.quote_mismatch'))
		}

		const prefix = (input.prefix ?? '').slice(-64)
		const suffix = (input.suffix ?? '').slice(0, 64)
		const [inserted] = await this.ctx.db
			.insert(annotations)
			.values({
				threadId: post.threadId,
				postId: post.postId,
				categoryId: post.resource.categoryId ?? post.threadId,
				authorId: userId,
				quoteText,
				prefix,
				suffix,
				body,
			})
			.returning()
		if (!inserted) throw new Error('Annotation insert returned no row')

		const authorRes = await this.forum.getUser(userId)
		const author = authorRes.isOk()
			? {
					id: authorRes.value.id,
					handle: authorRes.value.handle,
					displayName: authorRes.value.displayName,
				}
			: null

		if (post.authorId !== userId && author) {
			await this.notifyAnnotated(inserted.id, post, author, body)
		}

		return Result.ok({
			id: inserted.id,
			threadId: inserted.threadId,
			postId: inserted.postId,
			quoteText: inserted.quoteText,
			prefix: inserted.prefix,
			suffix: inserted.suffix,
			body: inserted.body,
			author,
			createdAt: inserted.createdAt.toISOString(),
			canDelete: true,
		})
	}

	async remove(
		principal: Principal,
		annotationId: string,
	): Promise<ForumResult<z.infer<typeof DeleteOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!isEntityId(annotationId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'annotation' }))
		}
		const [row] = await this.ctx.db
			.select()
			.from(annotations)
			.where(and(eq(annotations.id, annotationId), isNull(annotations.deletedAt)))
		if (!row) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'annotation' }))
		}
		const post = await this.forum.locatePost(principal, row.postId)
		if (post.isErr()) return Result.err(post.error)
		const canModerate = this.forum.can(principal, 'post.delete', {
			...post.value.resource,
			authorId: row.authorId,
		})
		if (row.authorId !== userId && !canModerate) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		await this.ctx.db
			.update(annotations)
			.set({ deletedAt: new Date() })
			.where(eq(annotations.id, row.id))
		return Result.ok({ id: row.id, deleted: true })
	}

	private async loadAuthors(
		ids: readonly string[],
	): Promise<Map<string, Pick<UserDto, 'id' | 'handle' | 'displayName'>>> {
		const unique = [...new Set(ids.filter(isEntityId))]
		const map = new Map<string, Pick<UserDto, 'id' | 'handle' | 'displayName'>>()
		await Promise.all(
			unique.map(async (id) => {
				const user = await this.forum.getUser(id)
				if (user.isOk()) {
					map.set(id, {
						id: user.value.id,
						handle: user.value.handle,
						displayName: user.value.displayName,
					})
				}
			}),
		)
		return map
	}

	private async notifyAnnotated(
		annotationId: string,
		post: Readonly<{
			postId: string
			threadId: string
			threadRef: string
			postNumber: number
			threadTitle: string
			authorId: string
		}>,
		actor: Pick<UserDto, 'id' | 'handle' | 'displayName'>,
		body: string,
	): Promise<void> {
		try {
			await this.forum.deliverNotification({
				id: annotationNoticeId(annotationId),
				recipientId: post.authorId,
				kind: 'post.annotated',
				...noticeFields(
					noticeDetail('notice.annotated', {
						actor: actor.displayName,
						title: post.threadTitle,
					}),
				),
				body: body.slice(0, 120),
				path: `/t/${post.threadRef}/${post.postNumber}`,
				threadId: post.threadId,
				postId: post.postId,
				actor,
				createdAt: new Date().toISOString(),
			})
		} catch (error) {
			this.ctx.log.error('could not send annotation notice', { error, annotationId })
		}
	}

	private async sync(event: PostAfterWriteEvent): Promise<void> {
		switch (event.kind) {
			case 'post.deleted':
				await this.ctx.db
					.update(annotations)
					.set({ deletedAt: new Date() })
					.where(and(eq(annotations.postId, event.postId), isNull(annotations.deletedAt)))
				return
			case 'thread.deleted':
				await this.ctx.db
					.update(annotations)
					.set({ deletedAt: new Date() })
					.where(and(eq(annotations.threadId, event.threadId), isNull(annotations.deletedAt)))
				return
			case 'thread.updated':
				if (event.categoryId !== event.previousCategoryId) {
					await this.ctx.db
						.update(annotations)
						.set({ categoryId: event.categoryId })
						.where(eq(annotations.threadId, event.threadId))
				}
				return
			default:
		}
	}
}

export default ForumAnnotationsPlugin

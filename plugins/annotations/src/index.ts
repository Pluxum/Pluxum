import { createHash } from 'node:crypto'
import {
	failure,
	isEntityId,
	noticeDetail,
	type ForumNotification,
	type NoticeDetail,
	type Principal,
	type UserDto,
} from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumCorePlugin, type ForumResult, type PostAfterWriteEvent } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import { and, asc, count, countDistinct, eq, inArray, isNull } from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import { annotations, AnnotationsDatabase } from './database'
import { AnnotationsWorkbench, type AnnotationsStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

export const ANNOTATIONS_EXT_ID = 'forum-annotations'
export const ANNOTATIONS_POST_HOOK_ID = 'forum-annotations.sync'

export const QUOTE_TEXT_MAX = 300
export const ANNOTATION_BODY_MAX = 1000

const AuthorDto = Type.Object({
	id: Type.String(),
	handle: Type.String(),
	displayName: Type.String(),
})

const ANONYMOUS_AUTHOR = { id: '', handle: '', displayName: '匿名成员' }

export const AnnotationDto = Type.Object({
	id: Type.String(),
	threadId: Type.String(),
	postId: Type.String(),
	quoteText: Type.String(),
	prefix: Type.String(),
	suffix: Type.String(),
	body: Type.String(),
	author: Type.Union([AuthorDto, Type.Null()]),
	createdAt: Type.String(),
	canDelete: Type.Boolean(),
})
export type AnnotationDto = Static<typeof AnnotationDto>

export const AnnotationList = Type.Object({
	items: Type.Array(AnnotationDto),
})
export type AnnotationList = Static<typeof AnnotationList>

const ListInput = Type.Object({ threadId: Type.String({ maxLength: 64 }) })

const CreateInput = Type.Object({
	postId: Type.String({ maxLength: 64 }),
	quoteText: Type.String({ minLength: 1, maxLength: QUOTE_TEXT_MAX }),
	prefix: Type.Optional(Type.String({ maxLength: 64 })),
	suffix: Type.Optional(Type.String({ maxLength: 64 })),
	body: Type.String({ minLength: 1, maxLength: ANNOTATION_BODY_MAX }),
})

const DeleteInput = Type.Object({ id: Type.String({ maxLength: 64 }) })
const DeleteOutput = Type.Object({ id: Type.String(), deleted: Type.Boolean() })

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
@Plugin({ displayName: 'Pluxum Annotations', startTimeoutMs: 30_000 })
export class ForumAnnotationsPlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof AnnotationsDatabase>

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
	) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(AnnotationsDatabase)
		this.ctx.effects.defer(
			this.core.registerUserRemoval({
				id: `${ANNOTATIONS_EXT_ID}.removal`,
				remove: async ({ userId, ghostId }) => {
					await this.database.transaction((tx) =>
						tx
							.update(annotations)
							.set({ authorId: ghostId })
							.where(eq(annotations.authorId, userId)),
					)
				},
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: ANNOTATIONS_EXT_ID,
				entity: 'post',
				load: (postIds) => this.postCounts(postIds),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: ANNOTATIONS_EXT_ID,
				slots: ['post.footer', 'thread.view'],
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPostHook({
				id: ANNOTATIONS_POST_HOOK_ID,
				afterWrite: (event) => this.sync(event),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: ANNOTATIONS_EXT_ID,
				action: 'list',
				method: 'GET',
				login: false,
				input: ListInput,
				output: AnnotationList,
				handle: ({ principal, input }) => this.listByThread(principal, input.threadId),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: ANNOTATIONS_EXT_ID,
				action: 'create',
				method: 'POST',
				login: true,
				input: CreateInput,
				output: AnnotationDto,
				handle: ({ principal, input }) => this.create(principal, input),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: ANNOTATIONS_EXT_ID,
				action: 'delete',
				method: 'POST',
				login: true,
				input: DeleteInput,
				output: DeleteOutput,
				handle: ({ principal, input }) => this.remove(principal, input.id),
			}),
		)
		this.ctx.service(WorkbenchRef)?.publish(AnnotationsWorkbench, {
			annotations: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<AnnotationsStatus> {
		const [[totalRow], [postsRow]] = await this.database.read((db) =>
			Promise.all([
				db.select({ value: count() }).from(annotations).where(isNull(annotations.deletedAt)),
				db
					.select({ value: countDistinct(annotations.postId) })
					.from(annotations)
					.where(isNull(annotations.deletedAt)),
			]),
		)
		return { total: totalRow?.value ?? 0, annotatedPosts: postsRow?.value ?? 0 }
	}

	async postCounts(postIds: readonly string[]): Promise<Map<string, Readonly<{ count: number }>>> {
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.database.read((db) =>
			db
				.select({ postId: annotations.postId, value: count() })
				.from(annotations)
				.where(and(inArray(annotations.postId, ids), isNull(annotations.deletedAt)))
				.groupBy(annotations.postId),
		)
		return new Map(rows.map((row) => [row.postId, { count: row.value }]))
	}

	async listByThread(
		principal: Principal,
		threadRef: string,
	): Promise<ForumResult<AnnotationList>> {
		const located = await this.core.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		const rows = await this.database.read((db) =>
			db
				.select()
				.from(annotations)
				.where(and(eq(annotations.threadId, located.value.threadId), isNull(annotations.deletedAt)))
				.orderBy(asc(annotations.createdAt)),
		)
		// In an anonymous thread readers see whose notes they are only for their own.
		const anonymous = (await this.core.anonymousThreadIds([located.value.threadId])).size > 0
		const authors = await this.loadAuthors(
			rows.map((row) => row.authorId).filter((id) => !anonymous || id === principal.userId),
		)
		const canModerate = this.core.can(principal, 'post.delete', located.value.resource)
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
		input: Static<typeof CreateInput>,
	): Promise<ForumResult<AnnotationDto>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.core.locatePost(principal, input.postId)
		if (located.isErr()) return Result.err(located.error)
		const post = located.value
		if (!this.core.can(principal, 'post.create', post.resource)) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		const quoteText = input.quoteText.trim()
		if (quoteText === '')
			return Result.err(failure('invalid', 'field.empty', { field: 'annotation_quote' }))
		if (Array.from(quoteText).length > QUOTE_TEXT_MAX) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'annotation_quote', max: QUOTE_TEXT_MAX }),
			)
		}
		const body = input.body.trim()
		if (body === '')
			return Result.err(failure('invalid', 'field.empty', { field: 'annotation_body' }))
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
		const [inserted] = await this.database.transaction((tx) =>
			tx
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
				.returning(),
		)
		if (!inserted) throw new Error('Annotation insert returned no row')

		const authorRes = await this.core.getUser(userId)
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
	): Promise<ForumResult<Static<typeof DeleteOutput>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!isEntityId(annotationId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'annotation' }))
		}
		const [row] = await this.database.read((db) =>
			db
				.select()
				.from(annotations)
				.where(and(eq(annotations.id, annotationId), isNull(annotations.deletedAt))),
		)
		if (!row) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'annotation' }))
		}
		const post = await this.core.locatePost(principal, row.postId)
		if (post.isErr()) return Result.err(post.error)
		const canModerate = this.core.can(principal, 'post.delete', {
			...post.value.resource,
			authorId: row.authorId,
		})
		if (row.authorId !== userId && !canModerate) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		await this.database.transaction((tx) =>
			tx.update(annotations).set({ deletedAt: new Date() }).where(eq(annotations.id, row.id)),
		)
		return Result.ok({ id: row.id, deleted: true })
	}

	private async loadAuthors(
		ids: readonly string[],
	): Promise<Map<string, Pick<UserDto, 'id' | 'handle' | 'displayName'>>> {
		const unique = [...new Set(ids.filter(isEntityId))]
		const map = new Map<string, Pick<UserDto, 'id' | 'handle' | 'displayName'>>()
		await Promise.all(
			unique.map(async (id) => {
				const user = await this.core.getUser(id)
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
			await this.core.deliverNotification({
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
			this.ctx.logger.error('could not send annotation notice', { error, annotationId })
		}
	}

	private async sync(event: PostAfterWriteEvent): Promise<void> {
		switch (event.kind) {
			case 'post.deleted':
				await this.database.transaction((tx) =>
					tx
						.update(annotations)
						.set({ deletedAt: new Date() })
						.where(and(eq(annotations.postId, event.postId), isNull(annotations.deletedAt))),
				)
				return
			case 'thread.deleted':
				await this.database.transaction((tx) =>
					tx
						.update(annotations)
						.set({ deletedAt: new Date() })
						.where(and(eq(annotations.threadId, event.threadId), isNull(annotations.deletedAt))),
				)
				return
			case 'thread.updated':
				if (event.categoryId !== event.previousCategoryId) {
					await this.database.transaction((tx) =>
						tx
							.update(annotations)
							.set({ categoryId: event.categoryId })
							.where(eq(annotations.threadId, event.threadId)),
					)
				}
				return
			default:
		}
	}
}

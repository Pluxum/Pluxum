import { resolve } from 'node:path'
import {
	type ForumApiService,
	answeredAuthorOf,
	type ForumResult,
	type PostAfterWriteEvent,
} from '@pluxum/core'
import {
	failure,
	GUEST,
	isEntityId,
	isNoticeKey,
	normalizePage,
	noticeDetail,
	noticeFields,
	renameNoticeActor,
	parseQueryInt,
	placeholderUser,
	markdownExcerpt,
	type ForumNotification,
	type NoticeDetail,
	type NotificationDto,
	type NotificationPageDto,
	type Principal,
	type UserDto,
} from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, count, desc, eq, isNull, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { notifications, notificationsTables } from './database.ts'

export { notificationsSchema, notificationsTables, type NotificationsTables } from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const NOTIFICATIONS_MIGRATIONS_DIR = resolve(
	import.meta.dirname,
	'../migrations/notifications',
)

/** The extension's ID: UI slot contributor ID and `/api/forum/ext/:extId` segment. */
export const NOTIFICATIONS_EXT_ID = 'forum-notifications'
export const INBOX_CHANNEL_ID = 'forum-notifications.inbox'
export const NOTIFICATIONS_POST_HOOK_ID = 'forum-notifications.replies'

/** Names the actor of notices about a topic that went anonymous after they were sent. */
const ANONYMOUS_ACTOR = '匿名用户'

export const ForumNotificationsConfig = z.object({
	/** Characters of the reply kept in a reply notification. */
	excerptChars: z
		.number()
		.int()
		.min(40)
		.max(500)
		.default(160)
		.meta({
			title: '回复摘要长度',
			description: '仅影响新通知',
			'x-ui': { step: 20 },
		}),
})
export type ForumNotificationsConfig = z.infer<typeof ForumNotificationsConfig>

export const NotificationActor = z.object({
	id: z.string(),
	handle: z.string(),
	displayName: z.string(),
	ext: z.record(z.string(), z.unknown()).optional(),
})
export type NotificationActor = z.infer<typeof NotificationActor>

export const NotificationItem = z.object({
	id: z.string(),
	recipientId: z.string(),
	kind: z.string(),
	title: z.string(),
	titleKey: z.string().nullable(),
	titleParams: z.record(z.string(), z.union([z.string(), z.number()])).nullable(),
	body: z.string().nullable(),
	path: z.string().nullable(),
	threadId: z.string().nullable(),
	postId: z.string().nullable(),
	actor: NotificationActor.nullable(),
	read: z.boolean(),
	readAt: z.string().nullable(),
	createdAt: z.string(),
})
export type NotificationItem = z.infer<typeof NotificationItem>

export const NotificationListResult = z.object({
	items: z.array(NotificationItem),
	page: z.number().int().min(1),
	pageSize: z.number().int().min(1),
	total: z.number().int().min(0),
	unreadCount: z.number().int().min(0),
})
export type NotificationListResult = z.infer<typeof NotificationListResult>

export const UnreadCountResult = z.object({
	count: z.number().int().min(0),
})
export type UnreadCountResult = z.infer<typeof UnreadCountResult>

export const MarkReadResult = z.object({
	id: z.string(),
	read: z.literal(true),
	readAt: z.string(),
	unreadCount: z.number().int().min(0),
})
export type MarkReadResult = z.infer<typeof MarkReadResult>

export const MarkReadAtResult = z.object({
	marked: z.number().int().min(0),
	unreadCount: z.number().int().min(0),
})
export type MarkReadAtResult = z.infer<typeof MarkReadAtResult>

export const MarkAllReadResult = z.object({
	marked: z.number().int().min(0),
	unreadCount: z.literal(0),
})
export type MarkAllReadResult = z.infer<typeof MarkAllReadResult>

// Query parameters on `GET` extActions arrive as strings.
const ListNotificationsInput = z.object({
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
	unreadOnly: z.string().max(10).optional(),
})

const EmptyInput = z.object({})

const MarkReadInput = z.object({
	id: z.string().max(64),
})

const MarkReadPathInput = z.object({
	path: z.string().min(1).max(300),
})

function summarizeReplyBody(raw: string, maxChars: number): string | undefined {
	return markdownExcerpt(raw, maxChars) || undefined
}

function optionalEntityId(value: string | undefined): string | null {
	return value !== undefined && isEntityId(value) ? value : null
}

/**
 * In-app notification inbox and reply notifier.
 *
 * Contributes:
 * - `notificationChannels` (`forum-notifications.inbox`) persisting `ForumNotification` rows;
 * - `postHooks` (`forum-notifications.replies`) emitting a notification via `core.deliverNotification`
 *   when someone replies to another user's thread;
 * - `uiSlots` (`shell.actions`) so the top-bar notification bell hides when this plugin stops;
 * - `extActions` under `/api/forum/ext/forum-notifications/{list,unread-count,mark-read,mark-read-path,mark-all-read}`.
 */
export class ForumNotificationsPlugin extends definePlugin({
	id: 'notifications',
	inject: ['forum', 'api'],
	config: ForumNotificationsConfig,
	database: notificationsTables,
}) {
	override setup(): void {
		// A removed account's inbox goes; what it did to others now reads as Ghost's.
		this.forum.registerUserRemoval({
			id: `${NOTIFICATIONS_EXT_ID}.removal`,
			remove: async ({ userId, ghostId }) => {
				const ghost = await this.forum.getUser(ghostId)
				const ghostName = ghost.isOk() ? ghost.value.displayName : 'Ghost'
				await this.ctx.db.delete(notifications).where(eq(notifications.recipientId, userId))
				await this.replaceActor(eq(notifications.actorId, userId), ghostId, ghostName)
			},
		})
		// The excerpt length is read per notification, so a new value applies without a restart.
		this.ctx.onConfigChange(() => {})

		this.forum.registerPaletteCommands({
			id: NOTIFICATIONS_EXT_ID,
			commands: [
				{
					id: 'inbox',
					label: '通知',
					keywords: ['消息', 'inbox'],
					href: '/notifications',
					signedIn: true,
				},
			],
		})
		this.forum.registerNotificationChannel({
			id: INBOX_CHANNEL_ID,
			deliver: (notification) => this.persistNotification(notification),
		})
		this.forum.registerPostHook({
			id: NOTIFICATIONS_POST_HOOK_ID,
			afterWrite: (event) => this.onPostAfterWrite(event),
		})
		this.forum.registerUiSlots({
			id: NOTIFICATIONS_EXT_ID,
			slots: ['shell.actions'],
		})
		this.registerActions(this.api)
	}

	private registerActions(api: ForumApiService): void {
		api.registerExtAction({
			extId: NOTIFICATIONS_EXT_ID,
			action: 'list',
			method: 'GET',
			login: true,
			input: ListNotificationsInput,
			output: NotificationListResult,
			handle: ({ principal, input }) =>
				this.list(principal, {
					page: parseQueryInt(input.page),
					pageSize: parseQueryInt(input.pageSize),
					unreadOnly: input.unreadOnly === 'true' || input.unreadOnly === '1',
				}),
		})
		api.registerExtAction({
			extId: NOTIFICATIONS_EXT_ID,
			action: 'unread-count',
			method: 'GET',
			login: true,
			input: EmptyInput,
			output: UnreadCountResult,
			handle: ({ principal }) => this.unreadCount(principal),
		})
		api.registerExtAction({
			extId: NOTIFICATIONS_EXT_ID,
			action: 'mark-read',
			method: 'POST',
			login: true,
			input: MarkReadInput,
			output: MarkReadResult,
			handle: ({ principal, input }) => this.markRead(principal, input.id),
		})
		api.registerExtAction({
			extId: NOTIFICATIONS_EXT_ID,
			action: 'mark-read-path',
			method: 'POST',
			login: true,
			input: MarkReadPathInput,
			output: MarkReadAtResult,
			handle: ({ principal, input }) => this.markReadAt(principal, input.path),
		})
		api.registerExtAction({
			extId: NOTIFICATIONS_EXT_ID,
			action: 'mark-all-read',
			method: 'POST',
			login: true,
			input: EmptyInput,
			output: MarkAllReadResult,
			handle: ({ principal }) => this.markAllRead(principal),
		})
	}

	/**
	 * Persists a delivered notification into the in-app inbox. Idempotent on `notification.id` so
	 * duplicate deliveries are harmless.
	 */
	private async persistNotification(notification: ForumNotification): Promise<void> {
		if (!isEntityId(notification.recipientId)) {
			throw new TypeError('Invalid notification recipientId')
		}
		if (!isEntityId(notification.id)) {
			throw new TypeError('Invalid notification id')
		}
		const parsedTime = Date.parse(notification.createdAt)
		if (Number.isNaN(parsedTime)) {
			throw new TypeError('Invalid notification createdAt')
		}
		await this.ctx.db
			.insert(notifications)
			.values({
				id: notification.id,
				recipientId: notification.recipientId,
				kind: notification.kind,
				title: notification.title,
				titleKey: notification.titleKey ?? null,
				titleParams: notification.titleParams ?? null,
				body: notification.body ?? null,
				path: notification.path ?? null,
				threadId: optionalEntityId(notification.threadId),
				postId: optionalEntityId(notification.postId),
				actorId: optionalEntityId(notification.actor?.id),
				createdAt: new Date(parsedTime),
			})
			.onConflictDoNothing({ target: notifications.id })
	}

	/** Rewrites matching notices to name `name` instead of the person they were about. */
	private async replaceActor(where: SQL, actorId: string | null, name: string): Promise<void> {
		await this.ctx.db.transaction(async (tx) => {
			const rows = await tx
				.select({
					id: notifications.id,
					title: notifications.title,
					titleKey: notifications.titleKey,
					titleParams: notifications.titleParams,
				})
				.from(notifications)
				.where(where)
			for (const { id, ...notice } of rows) {
				const { title, titleParams } = renameNoticeActor(notice, name)
				// oxlint-disable-next-line no-await-in-loop -- one transaction runs one statement at a time.
				await tx
					.update(notifications)
					.set({ actorId, title, titleParams })
					.where(eq(notifications.id, id))
			}
		})
	}

	private async onPostAfterWrite(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind === 'post.deleted') {
			if (isEntityId(event.postId)) {
				await this.ctx.db
					.update(notifications)
					.set({ body: null })
					.where(eq(notifications.postId, event.postId))
			}
			return
		}
		if (event.kind === 'thread.deleted') {
			if (isEntityId(event.threadId)) {
				await this.ctx.db
					.update(notifications)
					.set({ body: null })
					.where(eq(notifications.threadId, event.threadId))
			}
			return
		}
		if (event.kind === 'thread.updated') {
			const movedHidden =
				event.categoryId !== event.previousCategoryId &&
				!this.forum.can(GUEST, 'category.view', { categoryId: event.categoryId })
			if ((event.anonymous || movedHidden) && isEntityId(event.threadId)) {
				const inThread = eq(notifications.threadId, event.threadId)
				await this.ctx.db.update(notifications).set({ body: null }).where(inThread)
				if (event.anonymous) await this.replaceActor(inThread, null, ANONYMOUS_ACTOR)
			}
			return
		}
		if (event.kind !== 'post.created') return
		const recipientId = answeredAuthorOf(event)
		if (recipientId === event.authorId) return
		if (!isEntityId(recipientId)) return
		if (!isEntityId(event.postId)) {
			throw new TypeError('Invalid postId in post.created event')
		}

		const actorResult = await this.forum.getUser(event.authorId)
		const actor: UserDto = actorResult.isOk()
			? actorResult.value
			: placeholderUser(event.authorId, 'member')
		const excerpt = summarizeReplyBody(event.body, this.ctx.config.excerptChars)
		const notification: ForumNotification = {
			id: event.postId,
			recipientId,
			kind: event.parentId === null ? 'thread.reply' : 'post.reply',
			...noticeFields(replyNotice(actor.displayName, event)),
			...(excerpt === undefined ? {} : { body: excerpt }),
			path: `/t/${event.threadRef}/${event.postNumber}`,
			threadId: event.threadId,
			postId: event.postId,
			actor,
			createdAt: event.createdAt,
		}
		await this.forum.deliverNotification(notification)
	}

	/** Lists a page of notifications for the signed-in principal together with their unread count. */
	private async list(
		principal: Principal,
		options: { page?: number; pageSize?: number; unreadOnly?: boolean } = {},
	): Promise<ForumResult<NotificationPageDto>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const { page, pageSize } = normalizePage(options)
		const filter = options.unreadOnly
			? and(eq(notifications.recipientId, userId), isNull(notifications.readAt))
			: eq(notifications.recipientId, userId)
		const unreadFilter = and(eq(notifications.recipientId, userId), isNull(notifications.readAt))

		const [totalRow] = await this.ctx.db
			.select({ value: count() })
			.from(notifications)
			.where(filter)
		const [unreadRow] = await this.ctx.db
			.select({ value: count() })
			.from(notifications)
			.where(unreadFilter)
		const rows = await this.ctx.db
			.select()
			.from(notifications)
			.where(filter)
			.orderBy(desc(notifications.createdAt), desc(notifications.id))
			.limit(pageSize)
			.offset((page - 1) * pageSize)
		const total = totalRow?.value ?? 0
		const unread = unreadRow?.value ?? 0

		const actorIds = [
			...new Set(
				rows
					.map((row) => row.actorId)
					.filter((actorId): actorId is string => actorId !== null && isEntityId(actorId)),
			),
		]
		const actorsById = new Map<string, UserDto>()
		await Promise.all(
			actorIds.map(async (actorId) => {
				const resolved = await this.forum.getUser(actorId, principal)
				actorsById.set(actorId, resolved.isOk() ? resolved.value : placeholderUser(actorId))
			}),
		)

		const items: NotificationDto[] = rows.map((row) => ({
			id: row.id,
			recipientId: row.recipientId,
			kind: row.kind,
			title: row.title,
			titleKey: isNoticeKey(row.titleKey) ? row.titleKey : null,
			titleParams: row.titleParams ?? null,
			body: row.body,
			path: row.path,
			threadId: row.threadId,
			postId: row.postId,
			actor:
				row.actorId === null ? null : (actorsById.get(row.actorId) ?? placeholderUser(row.actorId)),
			read: row.readAt !== null,
			readAt: row.readAt === null ? null : row.readAt.toISOString(),
			createdAt: row.createdAt.toISOString(),
		}))

		return Result.ok({
			items,
			page,
			pageSize,
			total,
			unreadCount: unread,
		})
	}

	/** Returns the number of unread notifications for the signed-in principal. */
	private async unreadCount(principal: Principal): Promise<ForumResult<UnreadCountResult>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const [row] = await this.ctx.db
			.select({ value: count() })
			.from(notifications)
			.where(and(eq(notifications.recipientId, userId), isNull(notifications.readAt)))
		return Result.ok({ count: row?.value ?? 0 })
	}

	/**
	 * Marks one of the principal's own notifications as read. Returns `not_found` (404) when the
	 * notification does not exist or belongs to another account, leaving other accounts untouched.
	 */
	private async markRead(
		principal: Principal,
		notificationId: string,
	): Promise<ForumResult<MarkReadResult>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!isEntityId(notificationId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'notification' }))
		}

		const outcome = await this.ctx.db.transaction(async (tx) => {
			const [existing] = await tx
				.select({ id: notifications.id, readAt: notifications.readAt })
				.from(notifications)
				.where(and(eq(notifications.id, notificationId), eq(notifications.recipientId, userId)))
			if (!existing) return null

			const readAt = existing.readAt ?? new Date()
			if (existing.readAt === null) {
				await tx
					.update(notifications)
					.set({ readAt })
					.where(and(eq(notifications.id, notificationId), eq(notifications.recipientId, userId)))
			}
			const [unreadRow] = await tx
				.select({ value: count() })
				.from(notifications)
				.where(and(eq(notifications.recipientId, userId), isNull(notifications.readAt)))
			return {
				id: existing.id,
				read: true as const,
				readAt: readAt.toISOString(),
				unreadCount: unreadRow?.value ?? 0,
			}
		})

		if (!outcome) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'notification' }))
		}
		return Result.ok(outcome)
	}

	/**
	 * Marks the signed-in principal's unread notifications that lead to `path` as read: a page that
	 * shows what a notification is about (an open conversation) settles it without a click on it.
	 */
	private async markReadAt(
		principal: Principal,
		path: string,
	): Promise<ForumResult<MarkReadAtResult>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const updated = await this.ctx.db
			.update(notifications)
			.set({ readAt: new Date() })
			.where(
				and(
					eq(notifications.recipientId, userId),
					eq(notifications.path, path),
					isNull(notifications.readAt),
				),
			)
			.returning({ id: notifications.id })
		const [unreadRow] = await this.ctx.db
			.select({ value: count() })
			.from(notifications)
			.where(and(eq(notifications.recipientId, userId), isNull(notifications.readAt)))
		return Result.ok({ marked: updated.length, unreadCount: unreadRow?.value ?? 0 })
	}

	/** Marks all unread notifications of the signed-in principal as read. */
	private async markAllRead(principal: Principal): Promise<ForumResult<MarkAllReadResult>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const now = new Date()
		const updated = await this.ctx.db
			.update(notifications)
			.set({ readAt: now })
			.where(and(eq(notifications.recipientId, userId), isNull(notifications.readAt)))
			.returning({ id: notifications.id })
		return Result.ok({ marked: updated.length, unreadCount: 0 })
	}
}

export default ForumNotificationsPlugin

/** The title of a reply notice: the one who answered, and where (the reader's own thread or a floor in it). */
function replyNotice(
	actor: string,
	event: Extract<PostAfterWriteEvent, { kind: 'post.created' }>,
): NoticeDetail {
	const note = event.threadKind === 'note'
	if (event.parentId !== null) {
		return note
			? noticeDetail('notice.reply.in_note', { actor })
			: noticeDetail('notice.reply.in_topic', { actor, title: event.threadTitle })
	}
	return note
		? noticeDetail('notice.reply.note', { actor })
		: noticeDetail('notice.reply.topic', { actor, title: event.threadTitle })
}

// Mail, browser push and the digest ship in this package; each is still its own plugin.
export * from './mail/index.ts'
export * from './push/index.ts'
export * from './digest/index.ts'

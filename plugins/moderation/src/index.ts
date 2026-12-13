import { resolve } from 'node:path'
import type { ForumApiService } from '@pluxum/api'
import type { ForumAuth } from '@pluxum/auth'
import type { ForumResult, PostBeforeWriteEvent, PostHookRejection } from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import {
	failure,
	isEntityId,
	normalizePage,
	placeholderUser,
	type ForumAction,
	type ModerationLogDto,
	type ModerationLogPageDto,
	type ModerationQueuePageDto,
	type ModerationQueueStatus,
	type ModerationReportDto,
	type ModerationTargetType,
	type Principal,
	type UserBanStatusDto,
	type UserDto,
} from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { count, desc, eq, and, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { bans, moderationLogs, moderationTables, reports } from './database.ts'

export { moderationSchema, moderationTables, type ModerationTables } from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const MODERATION_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')

/** The extension's ID: key in `user.ext`, UI slot contributor ID and `/api/forum/ext/:extId` segment. */
export const MODERATION_EXT_ID = 'forum-moderation'
export const MODERATION_POLICY_ID = 'forum-moderation.bans'
export const MODERATION_POST_HOOK_ID = 'forum-moderation.filter'

const REASON_MAX_LENGTH = 500
const NOTE_MAX_LENGTH = 500

export const ForumModerationConfig = z.object({
	/** Words or phrases (matched case-insensitively after NFKC normalization) rejected in titles and post bodies. */
	blockedWords: z
		.array(z.string().trim().min(1).max(120))
		.default([])
		.meta({
			title: '屏蔽词',
			description: '标题或正文含有这些词时拒绝发布，不区分大小写和全半角',
			'x-ui': { itemLabel: '屏蔽词', addLabel: '添加屏蔽词' },
		}),
})
export type ForumModerationConfig = z.infer<typeof ForumModerationConfig>

/** Reviewing reports, resolving them and reading the moderation log. */
export const REPORTS_NODE = 'moderation.reports'
/** Banning and unbanning accounts (only those whose strongest role is below one's own). */
export const BAN_NODE = 'moderation.ban'

/** What a banned account may not do: every core write, and moderating (theirs and others'). */
const BANNED_CORE_WRITES = [
	'thread.create',
	'thread.edit',
	'thread.delete',
	'thread.moderate',
	'post.create',
	'post.edit',
	'post.delete',
	'post.react',
	'user.edit',
	'roles.manage',
] as const satisfies readonly ForumAction[]
const BANNED_WRITE_ACTIONS: ReadonlySet<string> = new Set([
	...BANNED_CORE_WRITES,
	'thread.edit.own',
	'thread.edit.any',
	'thread.delete.own',
	'thread.delete.any',
	'post.edit.own',
	'post.edit.any',
	'post.delete.own',
	'post.delete.any',
	'user.edit.own',
	'user.edit.any',
	'attachments.upload',
	'polls.create',
	'polls.vote',
	'collections.create',
	'messages.send',
	REPORTS_NODE,
	BAN_NODE,
])
const isBannedWrite = (action: string) => BANNED_WRITE_ACTIONS.has(action)

type ActiveBan = Readonly<{
	userId: string
	reason: string
	bannedBy: string
	createdAt: Date
	expiresAt: Date | null
}>

type ReportRow = typeof reports.$inferSelect

export const ModerationUser = z.object({
	id: z.string(),
	handle: z.string(),
	displayName: z.string(),
	ext: z.record(z.string(), z.unknown()).optional(),
})
export type ModerationUser = z.infer<typeof ModerationUser>

export const ReportSubmittedResult = z.object({
	id: z.string(),
	targetType: z.enum(['post', 'thread']),
	targetId: z.string(),
	threadId: z.string(),
	postId: z.string().nullable(),
	status: z.literal('open'),
	createdAt: z.string(),
})
export type ReportSubmittedResult = z.infer<typeof ReportSubmittedResult>

export const ModerationReportItem = z.object({
	id: z.string(),
	targetType: z.enum(['post', 'thread']),
	targetId: z.string(),
	threadId: z.string(),
	postId: z.string().nullable(),
	reason: z.string(),
	status: z.enum(['open', 'resolved', 'dismissed']),
	reporter: ModerationUser,
	targetAuthor: ModerationUser.nullable(),
	resolutionNote: z.string().nullable(),
	resolvedBy: ModerationUser.nullable(),
	resolvedAt: z.string().nullable(),
	createdAt: z.string(),
})
export type ModerationReportItem = z.infer<typeof ModerationReportItem>

export const ModerationQueueResult = z.object({
	items: z.array(ModerationReportItem),
	page: z.number().int().min(1),
	pageSize: z.number().int().min(1),
	total: z.number().int().min(0),
	openCount: z.number().int().min(0),
})
export type ModerationQueueResult = z.infer<typeof ModerationQueueResult>

export const BanResult = z.object({
	userId: z.string(),
	banned: z.literal(true),
	reason: z.string(),
	expiresAt: z.string().nullable(),
	revokedSessions: z.number().int().min(0),
})
export type BanResult = z.infer<typeof BanResult>

export const UnbanResult = z.object({
	userId: z.string(),
	banned: z.literal(false),
})
export type UnbanResult = z.infer<typeof UnbanResult>

export const ModerationLogItem = z.object({
	id: z.string(),
	actor: ModerationUser,
	action: z.string(),
	targetType: z.string(),
	targetId: z.string(),
	targetUser: ModerationUser.nullable(),
	detail: z.string().nullable(),
	createdAt: z.string(),
})
export type ModerationLogItem = z.infer<typeof ModerationLogItem>

export const ModerationLogsResult = z.object({
	items: z.array(ModerationLogItem),
	page: z.number().int().min(1),
	pageSize: z.number().int().min(1),
	total: z.number().int().min(0),
})
export type ModerationLogsResult = z.infer<typeof ModerationLogsResult>

const ReportInput = z.object({
	postId: z.string().max(64).optional(),
	targetId: z.string().max(64).optional(),
	targetType: z.enum(['post', 'thread']).optional(),
	reason: z.string().max(500),
})

// Query parameters on `GET` extActions arrive as strings.
const QueueInput = z.object({
	status: z.string().max(16).optional(),
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
})

const ResolveInput = z.object({
	reportId: z.string().max(64),
	decision: z.enum(['resolved', 'dismissed']),
	deleteTarget: z.boolean().optional(),
	note: z.string().max(500).optional(),
})

const BanInput = z.object({
	userId: z.string().max(64),
	reason: z.string().max(500),
	durationHours: z.number().gt(0).max(87_600).optional(),
})

const UnbanInput = z.object({
	userId: z.string().max(64),
	reason: z.string().max(500).optional(),
})

const LogsInput = z.object({
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
})

function queryInt(value: string | undefined): number | undefined {
	return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined
}

function isQueueStatus(value: string): value is ModerationQueueStatus {
	return value === 'open' || value === 'resolved' || value === 'dismissed' || value === 'all'
}

function normalizeMatchText(raw: string): string {
	return raw.normalize('NFKC').toLowerCase()
}

function cleanText(raw: string | undefined, maxLength: number): string | null {
	if (raw === undefined) return null
	const trimmed = raw.trim()
	if (!trimmed) return null
	const chars = Array.from(trimmed)
	return chars.length <= maxLength ? trimmed : null
}

/**
 * Reports, moderation queue, audit logs, word filtering and account bans.
 *
 * Contributes:
 * - `permissionPolicies` (`forum-moderation.bans`) synchronously denying write actions to banned accounts;
 * - `postHooks` (`forum-moderation.filter`) enforcing active bans as a pre-write safety net and rejecting configured `blockedWords`;
 * - `entityExtensions` on `user` (`forum-moderation`) exposing `{ banned, reason, expiresAt }` while actively banned;
 * - `uiSlots` (`post.actions`, `user.profile.tabs`);
 * - `extActions` under `/api/forum/ext/forum-moderation/{report,queue,resolve,ban,unban,logs}`.
 */
export class ForumModerationPlugin extends definePlugin({
	id: 'moderation',
	inject: ['forum', 'api', 'auth'],
	config: ForumModerationConfig,
	database: moderationTables,
}) {
	private readonly activeBans = new Map<string, ActiveBan>()

	override async setup(): Promise<void> {
		const forum: ForumApi = this.forum
		const api: ForumApiService = this.api

		// A removed account's ban goes with it; reports and the log keep their record, as Ghost's.
		forum.registerUserRemoval({
			id: `${MODERATION_EXT_ID}.removal`,
			remove: async ({ userId, ghostId }) => {
				await this.ctx.db.transaction(async (tx) => {
					await tx.delete(bans).where(eq(bans.userId, userId))
					await tx.update(bans).set({ bannedBy: ghostId }).where(eq(bans.bannedBy, userId))
					await tx.update(bans).set({ revokedBy: ghostId }).where(eq(bans.revokedBy, userId))
					await tx
						.update(reports)
						.set({ reporterId: ghostId })
						.where(eq(reports.reporterId, userId))
					await tx
						.update(reports)
						.set({ targetAuthorId: ghostId })
						.where(eq(reports.targetAuthorId, userId))
					await tx
						.update(reports)
						.set({ resolvedBy: ghostId })
						.where(eq(reports.resolvedBy, userId))
					await tx
						.update(moderationLogs)
						.set({ actorId: ghostId })
						.where(eq(moderationLogs.actorId, userId))
				})
				this.activeBans.delete(userId)
			},
		})
		await this.preloadActiveBans()
		// Blocked words are read on every write, so a new list applies as soon as it is saved.
		this.ctx.onConfigChange(() => {})
		this.ctx.onDispose(() => {
			this.activeBans.clear()
		})

		forum.registerPaletteCommands({
			id: 'forum-moderation',
			commands: [
				{
					id: 'queue',
					label: '审核队列',
					keywords: ['举报', '版主', 'moderation'],
					href: '/moderation',
					permission: REPORTS_NODE,
				},
			],
		})

		forum.registerPermissions({
			id: MODERATION_EXT_ID,
			label: '审核',
			nodes: [
				{
					node: REPORTS_NODE,
					label: '处理举报',
					description: '查看审核队列、处理举报和查看审核记录',
					default: 'moderator',
				},
				{
					node: BAN_NODE,
					label: '封禁账号',
					description: '只能封禁角色权重低于自己的账号，管理员不能被封禁',
					default: 'moderator',
				},
			],
		})

		forum.registerPermissionPolicy({
			id: MODERATION_POLICY_ID,
			evaluate: ({ principal, action }) => {
				if (!isBannedWrite(action)) return 'abstain'
				return this.activeBanOf(principal.userId) !== null ? 'deny' : 'abstain'
			},
		})

		forum.registerPostHook({
			id: MODERATION_POST_HOOK_ID,
			beforeWrite: (event) => this.onBeforeWrite(event),
		})

		forum.registerEntityExtension({
			id: MODERATION_EXT_ID,
			entity: 'user',
			load: (userIds) => this.userBanSummaries(userIds),
		})

		forum.registerUiSlots({
			id: MODERATION_EXT_ID,
			slots: ['post.actions', 'user.profile.tabs'],
		})

		api.registerExtAction({
			extId: MODERATION_EXT_ID,
			action: 'report',
			method: 'POST',
			login: true,
			input: ReportInput,
			output: ReportSubmittedResult,
			handle: ({ principal, input }) => this.submitReport(principal, input),
		})

		api.registerExtAction({
			extId: MODERATION_EXT_ID,
			action: 'queue',
			method: 'GET',
			login: true,
			input: QueueInput,
			output: ModerationQueueResult,
			handle: ({ principal, input }) =>
				this.listQueue(principal, {
					status: input.status,
					page: queryInt(input.page),
					pageSize: queryInt(input.pageSize),
				}),
		})

		api.registerExtAction({
			extId: MODERATION_EXT_ID,
			action: 'resolve',
			method: 'POST',
			login: true,
			input: ResolveInput,
			output: ModerationReportItem,
			handle: ({ principal, input }) => this.resolveReport(principal, input),
		})

		api.registerExtAction({
			extId: MODERATION_EXT_ID,
			action: 'ban',
			method: 'POST',
			login: true,
			input: BanInput,
			output: BanResult,
			handle: ({ principal, input }) => this.banUser(principal, input),
		})

		api.registerExtAction({
			extId: MODERATION_EXT_ID,
			action: 'unban',
			method: 'POST',
			login: true,
			input: UnbanInput,
			output: UnbanResult,
			handle: ({ principal, input }) => this.unbanUser(principal, input),
		})

		api.registerExtAction({
			extId: MODERATION_EXT_ID,
			action: 'logs',
			method: 'GET',
			login: true,
			input: LogsInput,
			output: ModerationLogsResult,
			handle: ({ principal, input }) =>
				this.listLogs(principal, {
					page: queryInt(input.page),
					pageSize: queryInt(input.pageSize),
				}),
		})
	}

	private async preloadActiveBans(): Promise<void> {
		const rows = await this.ctx.db.select().from(bans).where(isNull(bans.revokedAt))
		const now = Date.now()
		this.activeBans.clear()
		for (const row of rows) {
			if (row.expiresAt === null || row.expiresAt.getTime() > now) {
				this.activeBans.set(row.userId, {
					userId: row.userId,
					reason: row.reason,
					bannedBy: row.bannedBy,
					createdAt: row.createdAt,
					expiresAt: row.expiresAt,
				})
			}
		}
	}

	private activeBanOf(userId: string | null): ActiveBan | null {
		if (userId === null) return null
		const ban = this.activeBans.get(userId)
		if (!ban) return null
		if (ban.expiresAt !== null && ban.expiresAt.getTime() <= Date.now()) {
			this.activeBans.delete(userId)
			return null
		}
		return ban
	}

	private onBeforeWrite(event: PostBeforeWriteEvent): PostHookRejection | void {
		if (this.activeBanOf(event.principal.userId) !== null) {
			return failure('forbidden', 'ban.cannot_post')
		}
		const words = this.ctx.config.blockedWords
		if (words.length === 0) return undefined

		const texts: string[] = []
		switch (event.kind) {
			case 'thread.create':
				texts.push(event.title, event.body)
				break
			case 'thread.update':
				texts.push(event.title)
				break
			case 'post.create':
			case 'post.update':
				texts.push(event.body)
				break
		}

		const normalizedTexts = texts.map(normalizeMatchText)
		for (const rawWord of words) {
			const needle = normalizeMatchText(rawWord.trim())
			if (!needle) continue
			if (normalizedTexts.some((haystack) => haystack.includes(needle))) {
				return failure('invalid', 'content.banned_words')
			}
		}
		return undefined
	}

	private userBanSummaries(userIds: readonly string[]): Promise<Map<string, UserBanStatusDto>> {
		const out = new Map<string, UserBanStatusDto>()
		for (const userId of userIds) {
			const ban = this.activeBanOf(userId)
			if (!ban) continue
			out.set(userId, {
				banned: true,
				reason: ban.reason,
				expiresAt: ban.expiresAt === null ? null : ban.expiresAt.toISOString(),
			})
		}
		return Promise.resolve(out)
	}

	private ensureStaff(principal: Principal, node: string): ForumResult<string> {
		if (principal.userId === null) {
			return Result.err(failure('unauthenticated', 'auth.required'))
		}
		if (!this.forum.can(principal, node)) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		return Result.ok(principal.userId)
	}

	private async resolveUsers(
		userIds: readonly (string | null | undefined)[],
		viewer: Principal,
	): Promise<Map<string, UserDto>> {
		const uniqueIds = [
			...new Set(
				userIds.filter((userId): userId is string => userId != null && isEntityId(userId)),
			),
		]
		const byId = new Map<string, UserDto>()
		await Promise.all(
			uniqueIds.map(async (userId) => {
				const resolved = await this.forum.getUser(userId, viewer)
				byId.set(userId, resolved.isOk() ? resolved.value : placeholderUser(userId))
			}),
		)
		return byId
	}

	private toReportDto(
		row: ReportRow,
		usersById: ReadonlyMap<string, UserDto>,
	): ModerationReportDto {
		return {
			id: row.id,
			targetType: row.targetType,
			targetId: row.targetId,
			threadId: row.threadId,
			postId: row.postId,
			reason: row.reason,
			status: row.status,
			reporter: usersById.get(row.reporterId) ?? placeholderUser(row.reporterId),
			targetAuthor:
				row.targetAuthorId === null
					? null
					: (usersById.get(row.targetAuthorId) ?? placeholderUser(row.targetAuthorId)),
			resolutionNote: row.resolutionNote,
			resolvedBy:
				row.resolvedBy === null
					? null
					: (usersById.get(row.resolvedBy) ?? placeholderUser(row.resolvedBy)),
			resolvedAt: row.resolvedAt === null ? null : row.resolvedAt.toISOString(),
			createdAt: row.createdAt.toISOString(),
		}
	}

	/** Submits a member report against a visible post or thread, guarding against duplicate open reports. */
	async submitReport(
		principal: Principal,
		input: Readonly<{
			postId?: string
			targetId?: string
			targetType?: ModerationTargetType
			reason: string
		}>,
	): Promise<ForumResult<ReportSubmittedResult>> {
		const reporterId = principal.userId
		if (reporterId === null) {
			return Result.err(failure('unauthenticated', 'auth.required'))
		}
		if (this.activeBanOf(reporterId) !== null) {
			return Result.err(failure('forbidden', 'ban.cannot_act'))
		}

		const reason = cleanText(input.reason, REASON_MAX_LENGTH)
		if (reason === null) {
			return Result.err(
				!input.reason.trim()
					? failure('invalid', 'field.required', { field: 'report_reason' })
					: failure('invalid', 'field.too_long', {
							field: 'report_reason',
							max: REASON_MAX_LENGTH,
						}),
			)
		}

		const lookupPostId = input.postId ?? input.targetId
		if (!lookupPostId) {
			return Result.err(failure('invalid', 'report.no_target'))
		}

		const located = await this.forum.locatePost(principal, lookupPostId)
		if (located.isErr()) return Result.err(located.error)

		const targetType: ModerationTargetType = input.targetType ?? 'post'
		const threadId = located.value.threadId
		const postId = located.value.postId
		const targetId = targetType === 'thread' ? threadId : postId
		const storedPostId = targetType === 'post' ? postId : null
		const targetAuthorId = located.value.resource.authorId ?? null

		return this.ctx.db.transaction(async (tx) => {
			const [duplicate] = await tx
				.select({ id: reports.id })
				.from(reports)
				.where(
					and(
						eq(reports.reporterId, reporterId),
						eq(reports.targetType, targetType),
						eq(reports.targetId, targetId),
						eq(reports.status, 'open'),
					),
				)
				.limit(1)
			if (duplicate) {
				return Result.err(failure('conflict', 'report.duplicate'))
			}

			const [created] = await tx
				.insert(reports)
				.values({
					reporterId,
					targetType,
					targetId,
					threadId,
					postId: storedPostId,
					targetAuthorId,
					reason,
					status: 'open',
				})
				.returning()
			if (!created) throw new Error('Report insert returned no row')

			await tx.insert(moderationLogs).values({
				actorId: reporterId,
				action: 'report.created',
				targetType,
				targetId,
				detail: reason,
			})

			return Result.ok({
				id: created.id,
				targetType: created.targetType,
				targetId: created.targetId,
				threadId: created.threadId,
				postId: created.postId,
				status: 'open' as const,
				createdAt: created.createdAt.toISOString(),
			})
		})
	}

	/** Lists reports for staff, filtered by status (`open | resolved | dismissed | all`). */
	async listQueue(
		principal: Principal,
		options: { status?: string; page?: number; pageSize?: number } = {},
	): Promise<ForumResult<ModerationQueuePageDto>> {
		const staff = this.ensureStaff(principal, REPORTS_NODE)
		if (staff.isErr()) return Result.err(staff.error)

		const rawStatus = options.status ?? 'open'
		if (!isQueueStatus(rawStatus)) {
			return Result.err(failure('invalid', 'report.bad_status'))
		}
		const { page, pageSize } = normalizePage(options)
		const filter = rawStatus === 'all' ? undefined : eq(reports.status, rawStatus)

		const [[totalRow], [openRow], rows] = await Promise.all([
			this.ctx.db.select({ value: count() }).from(reports).where(filter),
			this.ctx.db.select({ value: count() }).from(reports).where(eq(reports.status, 'open')),
			this.ctx.db
				.select()
				.from(reports)
				.where(filter)
				.orderBy(desc(reports.createdAt), desc(reports.id))
				.limit(pageSize)
				.offset((page - 1) * pageSize),
		])

		const usersById = await this.resolveUsers(
			rows.flatMap((row) => [row.reporterId, row.targetAuthorId, row.resolvedBy]),
			principal,
		)

		return Result.ok({
			items: rows.map((row) => this.toReportDto(row, usersById)),
			page,
			pageSize,
			total: totalRow?.value ?? 0,
			openCount: openRow?.value ?? 0,
		})
	}

	/** Resolves or dismisses a report, optionally deleting the reported post or thread first. */
	async resolveReport(
		principal: Principal,
		input: Readonly<{
			reportId: string
			decision: 'resolved' | 'dismissed'
			deleteTarget?: boolean
			note?: string
		}>,
	): Promise<ForumResult<ModerationReportDto>> {
		const staff = this.ensureStaff(principal, REPORTS_NODE)
		if (staff.isErr()) return Result.err(staff.error)
		const actorId = staff.value

		if (!isEntityId(input.reportId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'report' }))
		}
		if (input.note !== undefined && Array.from(input.note.trim()).length > NOTE_MAX_LENGTH) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'resolution_note', max: NOTE_MAX_LENGTH }),
			)
		}
		const note = cleanText(input.note, NOTE_MAX_LENGTH)

		const [existing] = await this.ctx.db
			.select()
			.from(reports)
			.where(eq(reports.id, input.reportId))
			.limit(1)
		if (!existing) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'report' }))
		}

		const deleteTarget = input.decision === 'resolved' && input.deleteTarget === true
		if (deleteTarget) {
			if (existing.targetType === 'thread') {
				const deleted = await this.forum.deleteThread(principal, existing.threadId)
				if (deleted.isErr() && deleted.error.code !== 'not_found') {
					return Result.err(deleted.error)
				}
			} else {
				const targetPostId = existing.postId ?? existing.targetId
				const deleted = await this.forum.deletePost(principal, targetPostId)
				if (deleted.isErr()) {
					if (deleted.error.code === 'conflict') {
						// Reporting the opening post and choosing "delete target" deletes the whole thread.
						const threadDeleted = await this.forum.deleteThread(principal, existing.threadId)
						if (threadDeleted.isErr() && threadDeleted.error.code !== 'not_found') {
							return Result.err(threadDeleted.error)
						}
					} else if (deleted.error.code !== 'not_found') {
						return Result.err(deleted.error)
					}
				}
			}
		}

		const now = new Date()
		const logAction =
			input.decision === 'dismissed'
				? 'report.dismissed'
				: deleteTarget
					? 'report.resolved_deleted'
					: 'report.resolved'

		const updated = await this.ctx.db.transaction(async (tx) => {
			const [row] = await tx
				.update(reports)
				.set({
					status: input.decision,
					resolutionNote: note,
					resolvedBy: actorId,
					resolvedAt: now,
				})
				.where(eq(reports.id, existing.id))
				.returning()
			if (!row) return null

			await tx.insert(moderationLogs).values({
				actorId,
				action: logAction,
				targetType: existing.targetType,
				targetId: existing.targetId,
				detail: note,
			})
			return row
		})
		if (!updated) return Result.err(failure('not_found', 'entity.not_found', { entity: 'report' }))

		const usersById = await this.resolveUsers(
			[updated.reporterId, updated.targetAuthorId, updated.resolvedBy],
			principal,
		)
		return Result.ok(this.toReportDto(updated, usersById))
	}

	/** Bans a user (forbidding self or admins), updates the sync ban map and revokes live sessions. */
	async banUser(
		principal: Principal,
		input: Readonly<{
			userId: string
			reason: string
			durationHours?: number
		}>,
	): Promise<ForumResult<BanResult>> {
		const staff = this.ensureStaff(principal, BAN_NODE)
		if (staff.isErr()) return Result.err(staff.error)
		const actorId = staff.value

		if (!isEntityId(input.userId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		}
		if (actorId === input.userId) {
			return Result.err(failure('forbidden', 'ban.self'))
		}

		const reason = cleanText(input.reason, REASON_MAX_LENGTH)
		if (reason === null) {
			return Result.err(
				!input.reason.trim()
					? failure('invalid', 'field.required', { field: 'ban_reason' })
					: failure('invalid', 'field.too_long', { field: 'ban_reason', max: REASON_MAX_LENGTH }),
			)
		}

		if (
			input.durationHours !== undefined &&
			(!Number.isFinite(input.durationHours) || input.durationHours <= 0)
		) {
			return Result.err(failure('invalid', 'ban.duration'))
		}

		const targetUser = await this.forum.getUser(input.userId, principal)
		if (targetUser.isErr()) return Result.err(targetUser.error)

		const targetPrincipal = await this.forum.principalOf(input.userId)
		if (targetPrincipal.roles.includes('admin')) {
			return Result.err(failure('forbidden', 'ban.admin'))
		}
		if (!this.forum.outranks(principal, targetPrincipal)) {
			return Result.err(failure('forbidden', 'ban.outranked'))
		}

		const now = new Date()
		const expiresAt =
			input.durationHours === undefined
				? null
				: new Date(now.getTime() + Math.max(1, Math.round(input.durationHours * 3_600_000)))

		await this.ctx.db.transaction(async (tx) => {
			await tx
				.insert(bans)
				.values({
					userId: input.userId,
					reason,
					bannedBy: actorId,
					expiresAt,
					createdAt: now,
					revokedAt: null,
					revokedBy: null,
				})
				.onConflictDoUpdate({
					target: bans.userId,
					set: {
						reason,
						bannedBy: actorId,
						expiresAt,
						createdAt: now,
						revokedAt: null,
						revokedBy: null,
					},
				})

			await tx.insert(moderationLogs).values({
				actorId,
				action: 'user.banned',
				targetType: 'user',
				targetId: input.userId,
				detail:
					expiresAt === null
						? `${reason}（永久封禁）`
						: `${reason}（封禁至 ${expiresAt.toISOString()}）`,
			})
		})

		this.activeBans.set(input.userId, {
			userId: input.userId,
			reason,
			bannedBy: actorId,
			createdAt: now,
			expiresAt,
		})

		const auth: ForumAuth = this.auth
		const revokedSessions = await auth.revokeUserSessions(input.userId)

		return Result.ok({
			userId: input.userId,
			banned: true,
			reason,
			expiresAt: expiresAt === null ? null : expiresAt.toISOString(),
			revokedSessions,
		})
	}

	/** Lifts an active ban on a user and updates the synchronous ban map. */
	async unbanUser(
		principal: Principal,
		input: Readonly<{ userId: string; reason?: string }>,
	): Promise<ForumResult<UnbanResult>> {
		const staff = this.ensureStaff(principal, BAN_NODE)
		if (staff.isErr()) return Result.err(staff.error)
		const actorId = staff.value

		if (!isEntityId(input.userId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		}
		if (input.reason !== undefined && Array.from(input.reason.trim()).length > REASON_MAX_LENGTH) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'unban_note', max: REASON_MAX_LENGTH }),
			)
		}

		const targetUser = await this.forum.getUser(input.userId, principal)
		if (targetUser.isErr()) return Result.err(targetUser.error)

		const reason = cleanText(input.reason, REASON_MAX_LENGTH)
		const now = new Date()

		await this.ctx.db.transaction(async (tx) => {
			await tx
				.update(bans)
				.set({ revokedAt: now, revokedBy: actorId })
				.where(and(eq(bans.userId, input.userId), isNull(bans.revokedAt)))

			await tx.insert(moderationLogs).values({
				actorId,
				action: 'user.unbanned',
				targetType: 'user',
				targetId: input.userId,
				detail: reason,
			})
		})

		this.activeBans.delete(input.userId)

		return Result.ok({
			userId: input.userId,
			banned: false,
		})
	}

	/** Lists paginated moderation audit logs for staff. */
	async listLogs(
		principal: Principal,
		options: { page?: number; pageSize?: number } = {},
	): Promise<ForumResult<ModerationLogPageDto>> {
		const staff = this.ensureStaff(principal, REPORTS_NODE)
		if (staff.isErr()) return Result.err(staff.error)

		const { page, pageSize } = normalizePage(options)
		const [[totalRow], rows] = await Promise.all([
			this.ctx.db.select({ value: count() }).from(moderationLogs),
			this.ctx.db
				.select()
				.from(moderationLogs)
				.orderBy(desc(moderationLogs.createdAt), desc(moderationLogs.id))
				.limit(pageSize)
				.offset((page - 1) * pageSize),
		])

		const usersById = await this.resolveUsers(
			rows.flatMap((row) =>
				row.targetType === 'user' ? [row.actorId, row.targetId] : [row.actorId],
			),
			principal,
		)

		const items: ModerationLogDto[] = rows.map((row) => ({
			id: row.id,
			actor: usersById.get(row.actorId) ?? placeholderUser(row.actorId),
			action: row.action,
			targetType: row.targetType,
			targetId: row.targetId,
			targetUser:
				row.targetType === 'user'
					? (usersById.get(row.targetId) ?? placeholderUser(row.targetId))
					: null,
			detail: row.detail,
			createdAt: row.createdAt.toISOString(),
		}))

		return Result.ok({
			items,
			page,
			pageSize,
			total: totalRow?.value ?? 0,
		})
	}
}

export default ForumModerationPlugin

// Write limits, shipped beside moderation; still started, stopped and configured on its own.
export * from './rates.ts'

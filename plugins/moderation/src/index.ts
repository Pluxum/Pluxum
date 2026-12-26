import { resolve } from 'node:path'
import type {
	ForumApiService,
	ForumAuth,
	ForumResult,
	PostBeforeWriteEvent,
	PostHookRejection,
} from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import {
	accountableIds,
	failure,
	isEntityId,
	markdownExcerpt,
	normalizePage,
	parseQueryInt,
	placeholderUser,
	type ForumAction,
	type ModerationQueueStatus,
	type ModerationTargetType,
	type Principal,
	type UserBanStatusDto,
	type UserDto,
} from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, count, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { z } from 'zod'
import { bans, moderationLogs, moderationTables, reports } from './database.ts'

export { moderationSchema, moderationTables, type ModerationTables } from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const MODERATION_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations/moderation')

/** The extension's ID: key in `user.ext`, UI slot contributor ID and `/api/forum/ext/:extId` segment. */
export const MODERATION_EXT_ID = 'forum-moderation'
export const MODERATION_POLICY_ID = 'forum-moderation.bans'
export const MODERATION_POST_HOOK_ID = 'forum-moderation.filter'

const REASON_MAX_LENGTH = 500
const NOTE_MAX_LENGTH = 500
const EXCERPT_LENGTH = 200

export const ForumModerationConfig = z.object({
	/** Words or phrases (matched case-insensitively after NFKC normalization) rejected in titles and post bodies. */
	blockedWords: z
		.array(z.string().trim().min(1).max(120))
		.default([])
		.meta({
			title: '屏蔽词',
			description: '不区分大小写与全半角',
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
	'messages.manage',
	'follows.create',
	'activitypub.follow',
	'agents.manage',
	'trust.manage',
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
	targetType: z.enum(['post', 'thread', 'message']),
	targetId: z.string(),
	threadId: z.string().nullable(),
	postId: z.string().nullable(),
	status: z.literal('open'),
	createdAt: z.string(),
})
export type ReportSubmittedResult = z.infer<typeof ReportSubmittedResult>

/** What a report points at, as the reviewer may see it now. */
export const ReportTarget = z.object({
	/** Null when the thread is gone or hidden from the reviewer; empty for a note. */
	title: z.string().nullable(),
	/** Null when the content is gone or hidden from the reviewer. */
	excerpt: z.string().nullable(),
	floor: z.number().int().min(1).nullable(),
	/** Removing the target removes the whole thread, replies included. */
	opening: z.boolean(),
	replyCount: z.number().int().min(0),
	otherOpenReports: z.number().int().min(0),
})
export type ReportTarget = z.infer<typeof ReportTarget>

export const ModerationReportItem = z.object({
	id: z.string(),
	targetType: z.enum(['post', 'thread', 'message']),
	targetId: z.string(),
	threadId: z.string().nullable(),
	postId: z.string().nullable(),
	reason: z.string(),
	status: z.enum(['open', 'resolved', 'dismissed']),
	reporter: ModerationUser,
	targetAuthor: ModerationUser.nullable(),
	resolutionNote: z.string().nullable(),
	resolvedBy: ModerationUser.nullable(),
	resolvedAt: z.string().nullable(),
	createdAt: z.string(),
	target: ReportTarget,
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
	/** For a post or thread: its thread's title and a link, when the reader may see the thread. */
	targetTitle: z.string().nullable(),
	targetPath: z.string().nullable(),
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

export const CanBanResult = z.object({ canBan: z.boolean() })
export type CanBanResult = z.infer<typeof CanBanResult>

const ReportInput = z.object({
	postId: z.string().max(64).optional(),
	targetId: z.string().max(64).optional(),
	targetType: z.enum(['post', 'thread', 'message']).optional(),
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
	/** Required to delete what would take a whole thread with it. */
	deleteThread: z.boolean().optional(),
	note: z.string().max(500).optional(),
})

const BanInput = z.object({
	userId: z.string().max(64),
	reason: z.string().max(500),
	durationHours: z.number().gt(0).max(87_600).optional(),
})

const ReportIdInput = z.object({
	reportId: z.string().max(64),
})

const CanBanInput = z.object({
	userId: z.string().max(64),
})

const UnbanInput = z.object({
	userId: z.string().max(64),
	reason: z.string().max(500).optional(),
})

const LogsInput = z.object({
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
})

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
 * - `entityExtensions` on `user` (`forum-moderation`) exposing `{ banned, expiresAt }` while actively banned,
 *   plus `reason` for the account itself and those who may ban;
 * - a sign-in guard refusing banned accounts;
 * - `uiSlots` (`post.actions`, `user.profile.tabs`);
 * - `extActions` under `/api/forum/ext/forum-moderation/{report,queue,resolve,reopen,can-ban,ban,unban,logs}`.
 */
export class ForumModerationPlugin extends definePlugin({
	id: 'moderation',
	inject: ['forum', 'api', 'auth'],
	config: ForumModerationConfig,
	database: moderationTables,
	sudo: { disable: true },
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
				return this.banHolding(principal) !== null ? 'deny' : 'abstain'
			},
		})

		forum.registerSignInGuard({
			id: MODERATION_POLICY_ID,
			refuse: (userId) => {
				const ban = this.activeBanOf(userId)
				return ban === null
					? null
					: failure('forbidden', 'ban.cannot_sign_in', {
							until: ban.expiresAt?.toISOString() ?? '',
						})
			},
		})

		forum.registerPostHook({
			id: MODERATION_POST_HOOK_ID,
			beforeWrite: (event) => this.onBeforeWrite(event),
		})

		this.ctx.onDispose(
			forum.registerModerationLogger(MODERATION_EXT_ID, async (entry) => {
				await this.ctx.db.insert(moderationLogs).values({
					actorId: entry.actorId,
					action: entry.action,
					targetType: entry.targetType,
					targetId: entry.targetId,
					detail: entry.detail ?? null,
				})
			}),
		)

		forum.registerEntityExtension({
			id: MODERATION_EXT_ID,
			entity: 'user',
			load: (userIds, viewer) => this.userBanSummaries(userIds, viewer),
		})

		forum.registerUiSlots({
			id: MODERATION_EXT_ID,
			slots: ['post.actions', 'user.profile.tabs', 'user.manage'],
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
					page: parseQueryInt(input.page),
					pageSize: parseQueryInt(input.pageSize),
				}),
		})

		api.registerExtAction({
			extId: MODERATION_EXT_ID,
			action: 'get',
			method: 'GET',
			login: true,
			input: ReportIdInput,
			output: ModerationReportItem,
			handle: ({ principal, input }) => this.getReport(principal, input.reportId),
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
			action: 'reopen',
			method: 'POST',
			login: true,
			input: ReportIdInput,
			output: ModerationReportItem,
			handle: ({ principal, input }) => this.reopenReport(principal, input.reportId),
		})

		api.registerExtAction({
			extId: MODERATION_EXT_ID,
			action: 'can-ban',
			method: 'GET',
			login: true,
			input: CanBanInput,
			output: CanBanResult,
			handle: async ({ principal, input }) => {
				const bannable = await this.bannableBy(principal, input.userId)
				return Result.ok({ canBan: bannable.isOk() })
			},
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
					page: parseQueryInt(input.page),
					pageSize: parseQueryInt(input.pageSize),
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

	private activeBanOf(userId: string): ActiveBan | null {
		const ban = this.activeBans.get(userId)
		if (!ban) return null
		if (ban.expiresAt !== null && ban.expiresAt.getTime() <= Date.now()) {
			this.activeBans.delete(userId)
			return null
		}
		return ban
	}

	/** The ban holding the principal back: its own, or for a bot its owner's. */
	private banHolding(principal: Principal): ActiveBan | null {
		for (const userId of accountableIds(principal)) {
			const ban = this.activeBanOf(userId)
			if (ban) return ban
		}
		return null
	}

	private onBeforeWrite(event: PostBeforeWriteEvent): PostHookRejection | void {
		if (this.banHolding(event.principal) !== null) {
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

	private userBanSummaries(
		userIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, UserBanStatusDto>> {
		const out = new Map<string, UserBanStatusDto>()
		const mayBan = this.forum.can(viewer, BAN_NODE)
		for (const userId of userIds) {
			const ban = this.activeBanOf(userId)
			if (!ban) continue
			// The reason is a note to the account and to moderators, not to every visitor.
			const reason = mayBan || viewer.userId === userId ? { reason: ban.reason } : {}
			out.set(userId, {
				banned: true,
				...reason,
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
		target: ReportTarget,
	): ModerationReportItem {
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
			target,
		}
	}

	private async reportItems(
		rows: readonly ReportRow[],
		viewer: Principal,
	): Promise<ModerationReportItem[]> {
		if (rows.length === 0) return []
		const threadIds = rows
			.map((row) => row.threadId)
			.filter((threadId): threadId is string => threadId !== null)
		const [usersById, summaries, openCounts] = await Promise.all([
			this.resolveUsers(
				rows.flatMap((row) => [row.reporterId, row.targetAuthorId, row.resolvedBy]),
				viewer,
			),
			threadIds.length === 0 ? [] : this.forum.getThreadSummaries(viewer, threadIds),
			this.ctx.db
				.select({ targetId: reports.targetId, value: count() })
				.from(reports)
				.where(
					and(
						eq(reports.status, 'open'),
						inArray(
							reports.targetId,
							rows.map((row) => row.targetId),
						),
					),
				)
				.groupBy(reports.targetId),
		])
		const threadsById = new Map(summaries.map((thread) => [thread.id, thread]))
		const openByTarget = new Map(openCounts.map((row) => [row.targetId, row.value]))
		return Promise.all(
			rows.map(async (row) => {
				const openOnTarget = openByTarget.get(row.targetId) ?? 0
				if (row.targetType === 'message') {
					return this.toReportDto(row, usersById, {
						title: null,
						excerpt: row.targetExcerpt,
						floor: null,
						opening: false,
						replyCount: 0,
						otherOpenReports: Math.max(0, openOnTarget - (row.status === 'open' ? 1 : 0)),
					})
				}
				const postId =
					row.targetType === 'thread'
						? row.threadId === null
							? null
							: await this.forum.openingPostIdOf(row.threadId)
						: (row.postId ?? row.targetId)
				const located = postId === null ? null : await this.forum.locatePost(viewer, postId)
				const post = located?.isOk() ? located.value : null
				const thread = row.threadId === null ? undefined : threadsById.get(row.threadId)
				return this.toReportDto(row, usersById, {
					title: thread?.title ?? null,
					excerpt: post === null ? null : markdownExcerpt(post.body, EXCERPT_LENGTH),
					floor: post?.postNumber ?? null,
					opening: row.targetType === 'thread' || post?.postNumber === 1,
					replyCount: thread?.replyCount ?? 0,
					otherOpenReports: Math.max(0, openOnTarget - (row.status === 'open' ? 1 : 0)),
				})
			}),
		)
	}

	private async reportItem(row: ReportRow, viewer: Principal): Promise<ModerationReportItem> {
		const [item] = await this.reportItems([row], viewer)
		if (!item) throw new Error('Report has no item')
		return item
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
		if (this.banHolding(principal) !== null) {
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

		const targetType: ModerationTargetType = input.targetType ?? 'post'
		let threadId: string | null
		let targetId: string
		let storedPostId: string | null
		let targetAuthorId: string | null
		let targetExcerpt: string | null = null

		if (targetType === 'message') {
			const messageId = input.targetId
			if (!messageId) {
				return Result.err(failure('invalid', 'report.no_target'))
			}
			const found = await this.forum.lookupReportableMessage(principal, messageId)
			if (found === null) {
				return Result.err(failure('not_found', 'entity.not_found', { entity: 'message' }))
			}
			if (found.authorId === reporterId) {
				return Result.err(failure('invalid', 'report.self'))
			}
			threadId = null
			targetId = found.id
			storedPostId = null
			targetAuthorId = found.authorId
			targetExcerpt = found.body
		} else {
			const lookupPostId = input.postId ?? input.targetId
			if (!lookupPostId) {
				return Result.err(failure('invalid', 'report.no_target'))
			}

			const located = await this.forum.locatePost(principal, lookupPostId)
			if (located.isErr()) return Result.err(located.error)

			threadId = located.value.threadId
			const postId = located.value.postId
			targetId = targetType === 'thread' ? threadId : postId
			storedPostId = targetType === 'post' ? postId : null
			targetAuthorId = located.value.resource.authorId ?? null
		}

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
					targetExcerpt,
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
	): Promise<ForumResult<ModerationQueueResult>> {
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

		return Result.ok({
			items: await this.reportItems(rows, principal),
			page,
			pageSize,
			total: totalRow?.value ?? 0,
			openCount: openRow?.value ?? 0,
		})
	}

	/** One report, settled or not, as the queue shows it. */
	async getReport(
		principal: Principal,
		reportId: string,
	): Promise<ForumResult<ModerationReportItem>> {
		const staff = this.ensureStaff(principal, REPORTS_NODE)
		if (staff.isErr()) return Result.err(staff.error)
		const row = await this.findReport(reportId)
		const [item] = row ? await this.reportItems([row], principal) : []
		return item
			? Result.ok(item)
			: Result.err(failure('not_found', 'entity.not_found', { entity: 'report' }))
	}

	/**
	 * Resolves or dismisses an open report, optionally deleting what it points at. The report is
	 * claimed first, so two moderators cannot settle it twice, and reopened if the deletion fails.
	 */
	async resolveReport(
		principal: Principal,
		input: Readonly<{
			reportId: string
			decision: 'resolved' | 'dismissed'
			deleteTarget?: boolean
			deleteThread?: boolean
			note?: string
		}>,
	): Promise<ForumResult<ModerationReportItem>> {
		const staff = this.ensureStaff(principal, REPORTS_NODE)
		if (staff.isErr()) return Result.err(staff.error)
		const actorId = staff.value

		if (input.note !== undefined && Array.from(input.note.trim()).length > NOTE_MAX_LENGTH) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'resolution_note', max: NOTE_MAX_LENGTH }),
			)
		}
		const note = cleanText(input.note, NOTE_MAX_LENGTH)

		const existing = await this.findReport(input.reportId)
		if (!existing) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'report' }))
		}

		const deleteTarget = input.decision === 'resolved' && input.deleteTarget === true
		if (deleteTarget && existing.targetType === 'message') {
			return Result.err(failure('invalid', 'report.undeletable'))
		}
		const [claimed] = await this.ctx.db
			.update(reports)
			.set({
				status: input.decision,
				resolutionNote: note,
				resolvedBy: actorId,
				resolvedAt: new Date(),
			})
			.where(and(eq(reports.id, existing.id), eq(reports.status, 'open')))
			.returning()
		if (!claimed) return Result.err(failure('conflict', 'report.handled'))

		let removedThread = false
		if (deleteTarget) {
			const release = () =>
				this.ctx.db
					.update(reports)
					.set({ status: 'open', resolutionNote: null, resolvedBy: null, resolvedAt: null })
					.where(eq(reports.id, claimed.id))
			try {
				const deleted = await this.deleteTargetOf(principal, claimed, input.deleteThread === true)
				if (deleted.isErr()) {
					await release()
					return Result.err(deleted.error)
				}
				removedThread = deleted.value === 'thread'
			} catch (error) {
				await release()
				throw error
			}
		}

		await this.ctx.db.transaction(async (tx) => {
			if (deleteTarget) {
				// What the other open reports point at is gone too: one decision covers them.
				await tx
					.update(reports)
					.set({
						status: 'resolved',
						resolutionNote: note,
						resolvedBy: actorId,
						resolvedAt: claimed.resolvedAt,
					})
					.where(
						and(
							eq(reports.status, 'open'),
							removedThread && claimed.threadId !== null
								? eq(reports.threadId, claimed.threadId)
								: and(
										eq(reports.targetType, claimed.targetType),
										eq(reports.targetId, claimed.targetId),
									),
						),
					)
			}
			await tx.insert(moderationLogs).values({
				actorId,
				action:
					input.decision === 'dismissed'
						? 'report.dismissed'
						: deleteTarget
							? 'report.resolved_deleted'
							: 'report.resolved',
				targetType: claimed.targetType,
				targetId: claimed.targetId,
				detail: note,
			})
		})

		return Result.ok(await this.reportItem(claimed, principal))
	}

	/**
	 * Deletes the reported content, answering what went. Anything that takes a whole thread with it
	 * needs `wholeThread`; content that is already gone counts as deleted.
	 */
	private async deleteTargetOf(
		principal: Principal,
		report: ReportRow,
		wholeThread: boolean,
	): Promise<ForumResult<'post' | 'thread'>> {
		if (report.targetType === 'message' || report.threadId === null) {
			return Result.err(failure('invalid', 'report.undeletable'))
		}
		const postId = report.targetType === 'post' ? (report.postId ?? report.targetId) : null
		const located = postId === null ? null : await this.forum.locatePost(principal, postId)
		const takesThread = postId === null || (located?.isOk() && located.value.postNumber === 1)
		if (takesThread && !wholeThread) {
			return Result.err(failure('conflict', 'post.opening_undeletable'))
		}
		const deleted = takesThread
			? await this.forum.deleteThread(principal, report.threadId)
			: await this.forum.deletePost(principal, postId)
		if (deleted.isErr() && deleted.error.code !== 'not_found') return Result.err(deleted.error)
		return Result.ok(takesThread ? 'thread' : 'post')
	}

	private async findReport(reportId: string): Promise<ReportRow | undefined> {
		if (!isEntityId(reportId)) return undefined
		const [row] = await this.ctx.db.select().from(reports).where(eq(reports.id, reportId)).limit(1)
		return row
	}

	/** Puts a settled report back in the queue. An open one is returned as it is. */
	async reopenReport(
		principal: Principal,
		reportId: string,
	): Promise<ForumResult<ModerationReportItem>> {
		const staff = this.ensureStaff(principal, REPORTS_NODE)
		if (staff.isErr()) return Result.err(staff.error)
		const existing = await this.findReport(reportId)
		if (!existing) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'report' }))
		}

		const reopened = await this.ctx.db.transaction(async (tx) => {
			const [row] = await tx
				.update(reports)
				.set({ status: 'open', resolutionNote: null, resolvedBy: null, resolvedAt: null })
				.where(and(eq(reports.id, existing.id), ne(reports.status, 'open')))
				.returning()
			if (!row) return null
			await tx.insert(moderationLogs).values({
				actorId: staff.value,
				action: 'report.reopened',
				targetType: row.targetType,
				targetId: row.targetId,
				detail: null,
			})
			return row
		})
		return Result.ok(await this.reportItem(reopened ?? existing, principal))
	}

	/** The acting moderator's ID, if they may ban (or change the ban of) this account. */
	private async bannableBy(principal: Principal, userId: string): Promise<ForumResult<string>> {
		const staff = this.ensureStaff(principal, BAN_NODE)
		if (staff.isErr()) return staff

		if (!isEntityId(userId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		}
		if (staff.value === userId) {
			return Result.err(failure('forbidden', 'ban.self'))
		}
		const targetPrincipal = await this.forum.principalOf(userId)
		if (targetPrincipal.roles.includes('admin')) {
			return Result.err(failure('forbidden', 'ban.admin'))
		}
		if (!this.forum.outranks(principal, targetPrincipal)) {
			return Result.err(failure('forbidden', 'ban.outranked'))
		}
		return staff
	}

	/**
	 * Bans a user (forbidding self or admins), or changes the reason and end of the ban they are
	 * under, and ends their sessions.
	 */
	async banUser(
		principal: Principal,
		input: Readonly<{
			userId: string
			reason: string
			durationHours?: number
		}>,
	): Promise<ForumResult<BanResult>> {
		const bannable = await this.bannableBy(principal, input.userId)
		if (bannable.isErr()) return Result.err(bannable.error)
		const actorId = bannable.value

		const reason = cleanText(input.reason, REASON_MAX_LENGTH)
		if (reason === null) {
			return Result.err(
				!input.reason.trim()
					? failure('invalid', 'field.required', { field: 'ban_reason' })
					: failure('invalid', 'field.too_long', { field: 'ban_reason', max: REASON_MAX_LENGTH }),
			)
		}

		const targetUser = await this.forum.getUser(input.userId, principal)
		if (targetUser.isErr()) return Result.err(targetUser.error)

		const now = new Date()
		const expiresAt =
			input.durationHours === undefined
				? null
				: new Date(now.getTime() + Math.max(1, Math.round(input.durationHours * 3_600_000)))
		const action = this.activeBanOf(input.userId) === null ? 'user.banned' : 'user.ban_updated'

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
				action,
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
		const revokedSessions = await auth.revokeUserSessions(input.userId, 'ban')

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
	): Promise<ForumResult<ModerationLogsResult>> {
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

		const postIds = rows.flatMap((row) => (row.targetType === 'post' ? [row.targetId] : []))
		const [usersById, postReports] = await Promise.all([
			this.resolveUsers(
				rows.flatMap((row) =>
					row.targetType === 'user' ? [row.actorId, row.targetId] : [row.actorId],
				),
				principal,
			),
			// The log names a post by ID; the reports about it know its thread.
			postIds.length === 0
				? []
				: this.ctx.db
						.select({ postId: reports.targetId, threadId: reports.threadId })
						.from(reports)
						.where(and(eq(reports.targetType, 'post'), inArray(reports.targetId, postIds))),
		])
		const threadOfPost = new Map(
			postReports.flatMap((row) =>
				row.threadId === null ? [] : ([[row.postId, row.threadId]] as const),
			),
		)
		const threadIdOf = (row: (typeof rows)[number]) =>
			row.targetType === 'thread' ? row.targetId : threadOfPost.get(row.targetId)
		const summaries = await this.forum.getThreadSummaries(
			principal,
			rows.map(threadIdOf).filter((id) => id !== undefined),
		)
		const titles = new Map(summaries.map((thread) => [thread.id, thread.title]))

		const items: ModerationLogItem[] = rows.map((row) => {
			const threadId = threadIdOf(row)
			const title = threadId === undefined ? undefined : titles.get(threadId)
			const path = row.targetType === 'post' ? `/t/${threadId}/${row.targetId}` : `/t/${threadId}`
			return {
				id: row.id,
				actor: usersById.get(row.actorId) ?? placeholderUser(row.actorId),
				action: row.action,
				targetType: row.targetType,
				targetId: row.targetId,
				targetUser:
					row.targetType === 'user'
						? (usersById.get(row.targetId) ?? placeholderUser(row.targetId))
						: null,
				targetTitle: title ?? null,
				targetPath: title === undefined ? null : path,
				detail: row.detail,
				createdAt: row.createdAt.toISOString(),
			}
		})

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

// Trust levels ship in this package; they are still their own plugin.
export * from './trust/index.ts'

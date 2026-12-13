import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { ForumApiService } from '@pluxum/api'
import type { ForumApi, ForumResult, PostAfterWriteEvent } from '@pluxum/core'
import {
	failure,
	isEntityId,
	noticeDetail,
	type ForumNotification,
	type NoticeDetail,
	type Principal,
} from '@pluxum/domain'
import type { PostsApi } from '@pluxum/posts'
import { definePlugin, type PluginDatabase } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, asc, desc, eq, gte, gt, inArray, lte, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
	bounties,
	bountyTables,
	pointAccounts,
	pointLedger,
	type BountyTables,
} from './database.ts'

type _EnsureServices = [ForumApi, ForumApiService, PostsApi]

export {
	bounties,
	bountySchema,
	bountyTables,
	pointAccounts,
	pointLedger,
	type BountyTables,
} from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const BOUNTY_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')

export const BOUNTY_EXT_ID = 'forum-bounty'
export const BOUNTY_HOOK_ID = 'forum-bounty.points'

const DAY_MS = 86_400_000

const intOpt = (title: string, min: number, max: number, fallback: number) =>
	z.number().int().min(min).max(max).default(fallback).meta({ title })

export const ForumBountyConfig = z.object({
	initialBalance: intOpt('新成员初始积分', 0, 10_000, 100),
	postReward: intOpt('发帖 / 回复奖励积分', 0, 100, 2),
	reactionReward: intOpt('收到表态奖励积分', 0, 100, 1),
	minAmount: intOpt('最小悬赏积分', 1, 1000, 10),
	maxAmount: intOpt('最大悬赏积分', 10, 10_000, 500),
	defaultDays: intOpt('默认悬赏有效期（天）', 1, 90, 7),
})
export type ForumBountyConfig = z.infer<typeof ForumBountyConfig>

export type ThreadBountyExt = Readonly<{
	amount: number
	status: string
	expiresAt: string
	winnerPostId: string | null
}>

export type UserPointsExt = Readonly<{
	balance: number
}>

export type BountyApi = Readonly<{
	/** Refunds expired open bounties and returns the count refunded. */
	tick(nowMs?: number): Promise<number>
}>

declare module '@pluxum/sdk' {
	interface Services {
		bounty: BountyApi
	}
}

const BountyDto = z.object({
	threadId: z.string(),
	amount: z.number().int(),
	status: z.string(),
	expiresAt: z.string(),
	winnerPostId: z.string().nullable(),
})

const LedgerEntryDto = z.object({
	id: z.string(),
	delta: z.number().int(),
	reason: z.string(),
	refId: z.string().nullable(),
	createdAt: z.string(),
})

const WalletDto = z.object({
	userId: z.string(),
	balance: z.number().int(),
	earnedTotal: z.number().int(),
	spentTotal: z.number().int(),
	ledger: z.array(LedgerEntryDto),
})

const CreateInput = z.object({
	threadId: z.string().max(64),
	amount: z.number().int().min(1).max(100_000),
	days: z.number().int().min(1).max(90).optional(),
})

const AwardInput = z.object({
	threadId: z.string().max(64),
	postId: z.string().max(64),
})

const WalletInput = z.object({
	userId: z.string().max(64).optional(),
})

type BountyTx = Parameters<Parameters<PluginDatabase<BountyTables>['transaction']>[0]>[0]

function bountyNoticeId(threadId: string, postId: string): string {
	const hex = createHash('sha256').update(`bounty:${threadId}:${postId}`).digest('hex')
	const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function noticeFields(
	detail: NoticeDetail,
): Pick<ForumNotification, 'title' | 'titleKey' | 'titleParams'> {
	return { title: detail.title, titleKey: detail.key, titleParams: detail.params }
}

/**
 * Community points wallet and thread bounties (积分悬赏).
 * Earns points on posts and reactions, locks escrowed points on bounty creation,
 * auto-pays out on accepted solutions (`posts`), and refunds on expiry.
 */
export class ForumBountyPlugin extends definePlugin({
	id: 'bounty',
	inject: ['forum', 'api', 'posts'],
	provides: 'bounty',
	config: ForumBountyConfig,
	database: bountyTables,
}) {
	override async setup(): Promise<BountyApi> {
		this.forum.registerEntityExtension({
			id: BOUNTY_EXT_ID,
			entity: 'thread',
			load: (threadIds) => this.threadExt(threadIds),
		})
		this.forum.registerEntityExtension({
			id: BOUNTY_EXT_ID,
			entity: 'user',
			load: (userIds) => this.userExt(userIds),
		})
		this.forum.registerUiSlots({
			id: BOUNTY_EXT_ID,
			slots: [
				'composer.toolbar',
				'post.actions',
				'thread.badges',
				'post.after',
				'user.header',
				'user.profile.tabs',
			],
		})
		this.forum.registerPostHook({
			id: BOUNTY_HOOK_ID,
			afterWrite: (event) => this.onPostWritten(event),
		})
		this.posts.registerReactionListener(async (event) => {
			if (!event.on || event.postAuthorId === event.actorId) return
			if (this.ctx.config.reactionReward <= 0) return
			await this.creditPoints(
				event.postAuthorId,
				this.ctx.config.reactionReward,
				'reaction.received',
				event.postId,
			)
		})
		this.posts.registerSolutionListener(async (event) => {
			if (event.postId === null || event.answerAuthorId === null) return
			await this.settleForSolution(event.threadId, event.postId, event.answerAuthorId)
		})
		this.forum.registerUserRemoval({
			id: `${BOUNTY_EXT_ID}.removal`,
			remove: async ({ userId, ghostId }) => {
				await this.ctx.db.transaction(async (tx) => {
					await tx
						.update(bounties)
						.set({ status: 'cancelled', settledAt: new Date() })
						.where(and(eq(bounties.sponsorId, userId), eq(bounties.status, 'open')))
					await tx
						.update(bounties)
						.set({ winnerUserId: ghostId })
						.where(eq(bounties.winnerUserId, userId))
					await tx.delete(pointLedger).where(eq(pointLedger.userId, userId))
					await tx.delete(pointAccounts).where(eq(pointAccounts.userId, userId))
				})
			},
		})

		this.api.registerExtAction({
			extId: BOUNTY_EXT_ID,
			action: 'create',
			method: 'POST',
			login: true,
			input: CreateInput,
			output: BountyDto,
			handle: ({ principal, input }) => this.createBounty(principal, input),
		})
		this.api.registerExtAction({
			extId: BOUNTY_EXT_ID,
			action: 'award',
			method: 'POST',
			login: true,
			input: AwardInput,
			output: BountyDto,
			handle: ({ principal, input }) => this.awardManually(principal, input.threadId, input.postId),
		})
		this.api.registerExtAction({
			extId: BOUNTY_EXT_ID,
			action: 'wallet',
			method: 'GET',
			login: false,
			input: WalletInput,
			output: WalletDto,
			handle: ({ principal, input }) => this.getWallet(principal, input.userId),
		})

		await this.ctx.jobs.every('1h', 'expire-bounties', async () => {
			await this.tick()
		})

		return {
			tick: (nowMs) => this.tick(nowMs),
		}
	}

	async threadExt(threadIds: readonly string[]): Promise<Map<string, ThreadBountyExt>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.ctx.db.select().from(bounties).where(inArray(bounties.threadId, ids))
		return new Map(rows.map((r) => [r.threadId, this.toBountyDto(r)]))
	}

	async userExt(userIds: readonly string[]): Promise<Map<string, UserPointsExt>> {
		const ids = userIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.ctx.db
			.select()
			.from(pointAccounts)
			.where(inArray(pointAccounts.userId, ids))
		const byId = new Map(rows.map((r) => [r.userId, r.balance]))
		return new Map(
			ids.map((id) => [id, { balance: byId.get(id) ?? this.ctx.config.initialBalance }]),
		)
	}

	private async ensureAccountTx(tx: BountyTx, userId: string) {
		const [existing] = await tx.select().from(pointAccounts).where(eq(pointAccounts.userId, userId))
		if (existing) return existing
		const [created] = await tx
			.insert(pointAccounts)
			.values({ userId, balance: this.ctx.config.initialBalance })
			.onConflictDoNothing()
			.returning()
		if (created) return created
		const [retry] = await tx.select().from(pointAccounts).where(eq(pointAccounts.userId, userId))
		if (!retry) throw new Error(`Missing point account for ${userId}`)
		return retry
	}

	private async creditPoints(
		userId: string,
		amount: number,
		reason: string,
		refId?: string,
	): Promise<void> {
		if (!isEntityId(userId) || amount <= 0) return
		await this.ctx.db.transaction(async (tx) => {
			await this.ensureAccountTx(tx, userId)
			await tx
				.update(pointAccounts)
				.set({
					balance: sql`${pointAccounts.balance} + ${amount}`,
					earnedTotal: sql`${pointAccounts.earnedTotal} + ${amount}`,
					updatedAt: new Date(),
				})
				.where(eq(pointAccounts.userId, userId))
			await tx.insert(pointLedger).values({
				userId,
				delta: amount,
				reason,
				refId: refId ?? null,
			})
		})
	}

	private async onPostWritten(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind === 'thread.deleted') {
			await this.refundThreadIfOpen(event.threadId, 'bounty.cancelled')
			return
		}
		if (event.kind === 'thread.created' || event.kind === 'post.created') {
			if (this.ctx.config.postReward > 0) {
				await this.creditPoints(
					event.authorId,
					this.ctx.config.postReward,
					event.kind,
					event.postId,
				)
			}
		}
	}

	async getWallet(
		principal: Principal,
		requestedUserId?: string,
	): Promise<ForumResult<z.infer<typeof WalletDto>>> {
		const targetId = requestedUserId ?? principal.userId
		if (targetId === null || !isEntityId(targetId)) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		}
		const user = await this.forum.getUser(targetId)
		if (user.isErr()) return Result.err(user.error)

		const account = await this.ctx.db.transaction((tx) => this.ensureAccountTx(tx, targetId))
		const showLedger = principal.userId === targetId || principal.roles.includes('admin')
		const entries = showLedger
			? await this.ctx.db
					.select()
					.from(pointLedger)
					.where(eq(pointLedger.userId, targetId))
					.orderBy(desc(pointLedger.createdAt))
					.limit(30)
			: []

		return Result.ok({
			userId: targetId,
			balance: account.balance,
			earnedTotal: account.earnedTotal,
			spentTotal: account.spentTotal,
			ledger: entries.map((e) => ({
				id: e.id,
				delta: e.delta,
				reason: e.reason,
				refId: e.refId,
				createdAt: e.createdAt.toISOString(),
			})),
		})
	}

	async createBounty(
		principal: Principal,
		input: z.infer<typeof CreateInput>,
	): Promise<ForumResult<z.infer<typeof BountyDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (input.amount < this.ctx.config.minAmount || input.amount > this.ctx.config.maxAmount) {
			return Result.err(
				failure('invalid', 'bounty.invalid_amount', {
					min: this.ctx.config.minAmount,
					max: this.ctx.config.maxAmount,
				}),
			)
		}
		const located = await this.forum.locateThread(principal, input.threadId)
		if (located.isErr()) return Result.err(located.error)
		const openingId = await this.forum.openingPostIdOf(located.value.threadId)
		const snap = openingId ? await this.forum.postSnapshot(openingId) : null
		if (!snap || snap.authorId !== userId) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}

		const days = input.days ?? this.ctx.config.defaultDays
		const expiresAt = new Date(Date.now() + days * DAY_MS)

		const res = await this.ctx.db.transaction(async (tx) => {
			await this.ensureAccountTx(tx, userId)
			// Serialize creation by this sponsor before checking the unique thread bounty.
			await tx
				.select({ userId: pointAccounts.userId })
				.from(pointAccounts)
				.where(eq(pointAccounts.userId, userId))
				.for('update')
			const [existing] = await tx
				.select()
				.from(bounties)
				.where(eq(bounties.threadId, located.value.threadId))
			if (existing) {
				return Result.err(failure('conflict', 'bounty.already_exists'))
			}
			const [debited] = await tx
				.update(pointAccounts)
				.set({
					balance: sql`${pointAccounts.balance} - ${input.amount}`,
					spentTotal: sql`${pointAccounts.spentTotal} + ${input.amount}`,
					updatedAt: new Date(),
				})
				.where(and(eq(pointAccounts.userId, userId), gte(pointAccounts.balance, input.amount)))
				.returning({ userId: pointAccounts.userId })
			if (!debited)
				return Result.err(
					failure('invalid', 'bounty.insufficient_points', {
						required: input.amount,
						balance: (await this.ensureAccountTx(tx, userId)).balance,
					}),
				)
			await tx.insert(pointLedger).values({
				userId,
				delta: -input.amount,
				reason: 'bounty.escrow',
				refId: located.value.threadId,
			})
			const [row] = await tx
				.insert(bounties)
				.values({
					threadId: located.value.threadId,
					sponsorId: userId,
					amount: input.amount,
					status: 'open',
					expiresAt,
				})
				.returning()
			if (!row) throw new Error('Bounty insert failed')
			return Result.ok(this.toBountyDto(row))
		})
		return res
	}

	async awardManually(
		principal: Principal,
		threadRef: string,
		postId: string,
	): Promise<ForumResult<z.infer<typeof BountyDto>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const located = await this.forum.locatePost(principal, postId)
		if (located.isErr()) return Result.err(located.error)
		const post = located.value
		const threadLoc = await this.forum.locateThread(principal, threadRef)
		if (threadLoc.isErr() || post.threadId !== threadLoc.value.threadId) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'post' }))
		}
		if (post.postNumber === 1) {
			return Result.err(failure('invalid', 'bounty.not_open'))
		}

		const [row] = await this.ctx.db
			.select()
			.from(bounties)
			.where(eq(bounties.threadId, post.threadId))
		if (!row || row.status !== 'open') {
			return Result.err(failure('invalid', 'bounty.not_open'))
		}
		if (row.sponsorId !== userId && !principal.roles.includes('admin')) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		if (post.authorId === row.sponsorId) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		const settled = await this.settleForSolution(post.threadId, post.postId, post.authorId)
		if (!settled) return Result.err(failure('invalid', 'bounty.not_open'))
		return Result.ok(settled)
	}

	private async settleForSolution(
		threadId: string,
		postId: string,
		answerAuthorId: string,
	): Promise<z.infer<typeof BountyDto> | null> {
		if (!isEntityId(threadId) || !isEntityId(postId) || !isEntityId(answerAuthorId)) return null
		const now = new Date()
		const updated = await this.ctx.db.transaction(async (tx) => {
			const [open] = await tx
				.select()
				.from(bounties)
				.where(and(eq(bounties.threadId, threadId), eq(bounties.status, 'open')))
			if (!open || open.sponsorId === answerAuthorId) return null

			const [settled] = await tx
				.update(bounties)
				.set({
					status: 'awarded',
					winnerUserId: answerAuthorId,
					winnerPostId: postId,
					settledAt: now,
				})
				.where(
					and(
						eq(bounties.threadId, threadId),
						eq(bounties.status, 'open'),
						gt(bounties.expiresAt, now),
					),
				)
				.returning()
			if (!settled) return null

			await this.ensureAccountTx(tx, answerAuthorId)
			await tx
				.update(pointAccounts)
				.set({
					balance: sql`${pointAccounts.balance} + ${settled.amount}`,
					earnedTotal: sql`${pointAccounts.earnedTotal} + ${settled.amount}`,
					updatedAt: now,
				})
				.where(eq(pointAccounts.userId, answerAuthorId))
			await tx.insert(pointLedger).values({
				userId: answerAuthorId,
				delta: settled.amount,
				reason: 'bounty.won',
				refId: threadId,
			})
			return settled
		})
		if (!updated) return null

		try {
			const [sponsor, snap] = await Promise.all([
				this.forum.getUser(updated.sponsorId),
				this.forum.postSnapshot(postId),
			])
			if (sponsor.isOk()) {
				await this.forum.deliverNotification({
					id: bountyNoticeId(threadId, postId),
					recipientId: answerAuthorId,
					kind: 'bounty.awarded',
					...noticeFields(
						noticeDetail('notice.bounty_awarded', {
							actor: sponsor.value.displayName,
							amount: updated.amount,
							title: snap?.threadTitle ?? '',
						}),
					),
					path: snap ? `/t/${snap.threadRef}` : '/',
					threadId,
					postId,
					actor: sponsor.value,
					createdAt: now.toISOString(),
				})
			}
		} catch (error) {
			this.ctx.log.error('failed to deliver bounty award notification', { error, threadId })
		}

		return this.toBountyDto(updated)
	}

	private async refundThreadIfOpen(threadId: string, reason: string): Promise<boolean> {
		const now = new Date()
		return this.ctx.db.transaction(async (tx) => {
			const [refunded] = await tx
				.update(bounties)
				.set({
					status: reason === 'bounty.cancelled' ? 'cancelled' : 'refunded',
					settledAt: now,
				})
				.where(and(eq(bounties.threadId, threadId), eq(bounties.status, 'open')))
				.returning()
			if (!refunded) return false
			await this.ensureAccountTx(tx, refunded.sponsorId)
			await tx
				.update(pointAccounts)
				.set({
					balance: sql`${pointAccounts.balance} + ${refunded.amount}`,
					updatedAt: now,
				})
				.where(eq(pointAccounts.userId, refunded.sponsorId))
			await tx.insert(pointLedger).values({
				userId: refunded.sponsorId,
				delta: refunded.amount,
				reason,
				refId: threadId,
			})
			return true
		})
	}

	/** Refunds all expired open bounties back to their sponsors. */
	async tick(nowMs = Date.now()): Promise<number> {
		const now = new Date(nowMs)
		const expired = await this.ctx.db
			.select({ threadId: bounties.threadId })
			.from(bounties)
			.where(and(eq(bounties.status, 'open'), lte(bounties.expiresAt, now)))
			.orderBy(asc(bounties.expiresAt))
			.limit(50)
		return expired.reduce<Promise<number>>(
			(chain, row) =>
				chain.then(async (n) =>
					(await this.refundThreadIfOpen(row.threadId, 'bounty.refunded')) ? n + 1 : n,
				),
			Promise.resolve(0),
		)
	}

	/** Carries no user IDs: in an anonymous thread they would name the author and the winner. */
	private toBountyDto(row: typeof bounties.$inferSelect): z.infer<typeof BountyDto> {
		return {
			threadId: row.threadId,
			amount: row.amount,
			status: row.status,
			expiresAt: row.expiresAt.toISOString(),
			winnerPostId: row.winnerPostId,
		}
	}
}

export default ForumBountyPlugin

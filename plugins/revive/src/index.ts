import { isEntityId } from '@pluxum/domain'
import { ForumCorePlugin, type PostAfterWriteEvent } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Pg, type PluginDatabaseHandle } from '@pluxel/services/pg'
import type { Workbench } from '@pluxel/workbench'
import { and, count, desc, eq, gte, inArray } from 'drizzle-orm'
import * as v from 'valibot'
import * as f from 'valibot-form'
import { revivals, ReviveDatabase } from './database'
import { ReviveWorkbench, type ReviveStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

/** The extension's ID: the key of its data in `ext` and its key in `/meta`'s slots. */
export const REVIVE_EXT_ID = 'forum-revive'
export const REVIVE_POST_HOOK_ID = 'forum-revive.watch'

/** A thread keeps its 「被顶起」 tag in lists this long after the reply that woke it. */
export const BADGE_DAYS = 7
const DAY_MS = 86_400_000

export const ForumReviveConfig = v.object({
	dormantDays: v.optional(
		v.pipe(
			v.number(),
			v.integer(),
			v.minValue(7),
			v.maxValue(3650),
			f.formMeta({
				title: '沉睡天数',
				description: '帖子这么多天没有新回复后，下一条回复算作「顶起」。只影响之后的回复',
			}),
			f.numberMeta({ step: 30 }),
		),
		180,
	),
})
export type ForumReviveConfig = v.InferOutput<typeof ForumReviveConfig>

/** What a revived thread's `ext['forum-revive']` holds, while its tag shows. */
export type ThreadRevival = Readonly<{ dormantDays: number; revivedAt: string }>
/** What the waking reply's `ext['forum-revive']` holds. */
export type PostRevival = Readonly<{ dormantDays: number }>

/**
 * 「老帖被顶起」. A reply to a thread nobody had written in for `dormantDays` days is recorded; the
 * thread shows 「沉睡 N 天后被顶起」 in lists for `BADGE_DAYS` days, and its page shows a divider
 * above that reply: 「以下是 N 天后的回复」.
 *
 * Contributes:
 * - `entityExtensions`: on threads, the latest revival while it is recent; on posts, the revival
 *   that reply caused;
 * - `uiSlots`: the tag (`thread.badges`) and the divider (`post.before`);
 * - `postHooks` (`forum-revive.watch`), which reads `previousLastPostAt` from each new reply.
 *
 * Stopping it removes all of that; replies written meanwhile are not looked at.
 */
// PGlite compiles its WASM module on first use, which can exceed the default start timeout.
@Plugin({ displayName: 'Pluxum Revive', startTimeoutMs: 30_000 })
export class ForumRevivePlugin extends BasePlugin {
	private database!: PluginDatabaseHandle<typeof ReviveDatabase>
	private readonly config = this.configs.use(ForumReviveConfig)

	constructor(private readonly core: ForumCorePlugin) {
		super()
	}

	protected override async init(): Promise<void> {
		this.database = await this.ctx.service(Pg).use(ReviveDatabase)
		// The threshold is read per reply, so a new value applies as is.
		this.configs.onUpdate(this.config, () => {})
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: REVIVE_EXT_ID,
				entity: 'thread',
				load: (threadIds) => this.threadRevivals(threadIds),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerEntityExtension({
				id: REVIVE_EXT_ID,
				entity: 'post',
				load: (postIds) => this.postRevivals(postIds),
			}),
		)
		this.ctx.effects.defer(
			this.core.registerUiSlots({ id: REVIVE_EXT_ID, slots: ['thread.badges', 'post.before'] }),
		)
		this.ctx.effects.defer(
			this.core.registerPostHook({
				id: REVIVE_POST_HOOK_ID,
				afterWrite: (event) => this.watch(event),
			}),
		)
		this.ctx.service(WorkbenchRef)?.publish(ReviveWorkbench, {
			revive: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<ReviveStatus> {
		const [[all], [recent]] = await this.database.read((db) =>
			Promise.all([
				db.select({ value: count() }).from(revivals),
				db
					.select({ value: count() })
					.from(revivals)
					.where(gte(revivals.revivedAt, new Date(Date.now() - BADGE_DAYS * DAY_MS))),
			]),
		)
		return {
			dormantDays: this.config.dormantDays,
			revivals: all?.value ?? 0,
			recent: recent?.value ?? 0,
		}
	}

	/** The latest revival of each given thread, for those revived in the last `BADGE_DAYS` days. */
	async threadRevivals(threadIds: readonly string[]): Promise<Map<string, ThreadRevival>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.database.read((db) =>
			db
				.selectDistinctOn([revivals.threadId])
				.from(revivals)
				.where(
					and(
						inArray(revivals.threadId, ids),
						gte(revivals.revivedAt, new Date(Date.now() - BADGE_DAYS * DAY_MS)),
					),
				)
				.orderBy(revivals.threadId, desc(revivals.revivedAt)),
		)
		return new Map(
			rows.map((row) => [
				row.threadId,
				{ dormantDays: row.dormantDays, revivedAt: row.revivedAt.toISOString() },
			]),
		)
	}

	/** The revival each given reply caused, for those that woke their thread. */
	async postRevivals(postIds: readonly string[]): Promise<Map<string, PostRevival>> {
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.database.read((db) =>
			db.select().from(revivals).where(inArray(revivals.postId, ids)),
		)
		return new Map(rows.map((row) => [row.postId, { dormantDays: row.dormantDays }]))
	}

	private async watch(event: PostAfterWriteEvent): Promise<void> {
		switch (event.kind) {
			case 'post.created': {
				const slept = Date.parse(event.createdAt) - Date.parse(event.previousLastPostAt)
				const days = Math.floor(slept / DAY_MS)
				if (!Number.isFinite(days) || days < this.config.dormantDays) return
				await this.database.transaction((tx) =>
					tx
						.insert(revivals)
						.values({
							postId: event.postId,
							threadId: event.threadId,
							dormantDays: days,
							revivedAt: new Date(event.createdAt),
						})
						.onConflictDoNothing(),
				)
				return
			}
			case 'post.deleted':
				await this.database.transaction((tx) =>
					tx.delete(revivals).where(eq(revivals.postId, event.postId)),
				)
				return
			case 'thread.deleted':
				await this.database.transaction((tx) =>
					tx.delete(revivals).where(eq(revivals.threadId, event.threadId)),
				)
				return
			default:
		}
	}
}

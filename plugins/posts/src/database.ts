// Server-only: Pluxum Interactions' tables, all in `plugin_posts`. Rows refer to the forum core's
// threads, posts and users by their stable IDs only; there are no foreign keys across plugins.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { index, integer, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const postsSchema = pluginSchema('posts')

/** Likes and 「有用」 on posts. */
export const reactions = postsSchema.table(
	'reactions',
	{
		postId: uuid('post_id').notNull(),
		userId: uuid('user_id').notNull(),
		/** `like` or `useful`. */
		kind: text('kind').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	// Leading with the post serves the per-page batch read; the key makes a repeated reaction a no-op.
	(table) => [primaryKey({ columns: [table.postId, table.userId, table.kind] })],
)

/**
 * The accepted answer of a thread: at most one per thread. The answer's floor, author and opening
 * words are copied here when it is accepted (and the words again when it is edited), so a thread
 * list can show what solved it without asking the core for the post.
 */
export const solutions = postsSchema.table(
	'solutions',
	{
		threadId: uuid('thread_id').primaryKey(),
		postId: uuid('post_id').notNull(),
		postNumber: integer('post_number').notNull(),
		answerAuthorId: uuid('answer_author_id').notNull(),
		excerpt: text('excerpt').notNull(),
		acceptedBy: uuid('accepted_by').notNull(),
		acceptedAt: timestamp('accepted_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('solutions_post_idx').on(table.postId)],
)

/** When a member last read a thread to its end. */
export const threadReads = postsSchema.table(
	'thread_reads',
	{
		userId: uuid('user_id').notNull(),
		threadId: uuid('thread_id').notNull(),
		readAt: timestamp('read_at', { withTimezone: true }).defaultNow().notNull(),
	},
	// Leading with the member serves the per-page batch read of one viewer.
	(table) => [primaryKey({ columns: [table.userId, table.threadId] })],
)

/** The moment a member first looked at a thread list: what happened before it counts as read. */
export const readerBaselines = postsSchema.table('reader_baselines', {
	userId: uuid('user_id').primaryKey(),
	since: timestamp('since', { withTimezone: true }).defaultNow().notNull(),
})

/** One unsent text per member and writing place (`reply:<threadId>`, `topic`, …). */
export const drafts = postsSchema.table(
	'drafts',
	{
		userId: uuid('user_id').notNull(),
		key: text('key').notNull(),
		body: text('body').notNull(),
		/** The version of a post this was written over; null for new writing. */
		base: text('base'),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.userId, table.key] }),
		// Finds a member's oldest drafts when they go over the limit.
		index('drafts_user_updated_idx').on(table.userId, table.updatedAt),
	],
)

/** A reply that woke a thread nobody had written in for a long time. */
export const revivals = postsSchema.table(
	'revivals',
	{
		postId: uuid('post_id').primaryKey(),
		threadId: uuid('thread_id').notNull(),
		/** Whole days between the thread's last post and this reply. */
		dormantDays: integer('dormant_days').notNull(),
		revivedAt: timestamp('revived_at', { withTimezone: true }).notNull(),
	},
	(table) => [index('revivals_thread_idx').on(table.threadId, table.revivedAt)],
)

export const postsTables = {
	reactions,
	solutions,
	threadReads,
	readerBaselines,
	drafts,
	revivals,
}
export type PostsTables = typeof postsTables

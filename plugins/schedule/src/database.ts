import { boolean, index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** Threads/replies queued for future publication. */
export const scheduledPosts = pgTable(
	'scheduled_posts',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		authorId: uuid('author_id').notNull(),
		anonymous: boolean('anonymous').notNull().default(false),
		kind: text('kind').notNull(),
		categoryId: uuid('category_id'),
		threadId: uuid('thread_id'),
		title: text('title'),
		body: text('body').notNull(),
		scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
		claimedAt: timestamp('claimed_at', { withTimezone: true }),
		publishedAt: timestamp('published_at', { withTimezone: true }),
		publishedThreadId: uuid('published_thread_id'),
		publishedPostId: uuid('published_post_id'),
		status: text('status').notNull().default('pending'),
		error: text('error'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('scheduled_posts_due_idx').on(table.status, table.scheduledAt),
		index('scheduled_posts_author_idx').on(table.authorId, table.scheduledAt),
	],
)

/** Sealed opening post bodies revealed only once `unlockAt` is reached. */
export const timeCapsules = pgTable(
	'time_capsules',
	{
		postId: uuid('post_id').primaryKey(),
		threadId: uuid('thread_id').notNull(),
		authorId: uuid('author_id').notNull(),
		sealedBody: text('sealed_body').notNull(),
		unlockAt: timestamp('unlock_at', { withTimezone: true }).notNull(),
		unlockedAt: timestamp('unlocked_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('time_capsules_unlock_idx').on(table.unlockedAt, table.unlockAt),
		index('time_capsules_thread_idx').on(table.threadId),
	],
)

/** Users subscribed to an unlock notification for a time capsule. */
export const capsuleSubscribers = pgTable(
	'capsule_subscribers',
	{
		postId: uuid('post_id').notNull(),
		userId: uuid('user_id').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [primaryKey({ columns: [table.postId, table.userId] })],
)

export const ScheduleDatabase = defineDatabase({
	schema: { scheduledPosts, timeCapsules, capsuleSubscribers },
})

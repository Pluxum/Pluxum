import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** Inline text-selection annotations attached to posts. */
export const annotations = pgTable(
	'annotations',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		threadId: uuid('thread_id').notNull(),
		postId: uuid('post_id').notNull(),
		categoryId: uuid('category_id').notNull(),
		authorId: uuid('author_id').notNull(),
		quoteText: text('quote_text').notNull(),
		prefix: text('prefix').notNull().default(''),
		suffix: text('suffix').notNull().default(''),
		body: text('body').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
	},
	(table) => [
		index('annotations_thread_post_idx').on(table.threadId, table.postId, table.createdAt),
	],
)

export const AnnotationsDatabase = defineDatabase({
	schema: { annotations },
})

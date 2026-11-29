// Server-only: the quotes plugin's own managed database. Rows refer to the forum core's threads,
// posts and users by their stable IDs only; there are no foreign keys across plugins.
import { index, pgTable, primaryKey, timestamp, uuid } from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/**
 * One post linking to a floor of another thread (the opening post when it links to the thread
 * itself). Written from the post's text after every write, so it always matches what the post
 * says now; links within the same thread are not quotes.
 */
export const quotes = pgTable(
	'quotes',
	{
		sourcePostId: uuid('source_post_id').notNull(),
		sourceThreadId: uuid('source_thread_id').notNull(),
		sourceAuthorId: uuid('source_author_id').notNull(),
		targetThreadId: uuid('target_thread_id').notNull(),
		targetPostId: uuid('target_post_id').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.sourcePostId, table.targetPostId] }),
		index('quotes_target_thread_idx').on(table.targetThreadId, table.createdAt),
		index('quotes_target_post_idx').on(table.targetPostId),
		index('quotes_source_thread_idx').on(table.sourceThreadId),
	],
)

export const QuotesDatabase = defineDatabase({
	schema: { quotes },
})

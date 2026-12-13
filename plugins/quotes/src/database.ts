// Server-only: the quotes plugin's own managed database in `plugin_quotes`. Rows refer to the
// forum core's threads, posts and users by their stable IDs only; there are no foreign keys across
// plugins.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { index, primaryKey, timestamp, uuid } from 'drizzle-orm/pg-core'

export const quotesSchema = pluginSchema('quotes')

/**
 * One post linking to a floor of another thread (the opening post when it links to the thread
 * itself). Written from the post's text after every write, so it always matches what the post
 * says now; links within the same thread are not quotes.
 */
export const quotes = quotesSchema.table(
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

export const quotesTables = { quotes }
export type QuotesTables = typeof quotesTables

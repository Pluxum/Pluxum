// Server-only: the revive plugin's own managed database. Rows refer to the forum core's threads
// and posts by their stable IDs only; there are no foreign keys across plugins.
import { index, integer, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** A reply that woke a thread nobody had written in for a long time. */
export const revivals = pgTable(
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

export const ReviveDatabase = defineDatabase({
	schema: { revivals },
})

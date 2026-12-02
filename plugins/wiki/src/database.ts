import { pgTable, timestamp, uuid } from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** Opening posts marked as collaborative Wiki pages. */
export const wikiPosts = pgTable('wiki_posts', {
	postId: uuid('post_id').primaryKey(),
	threadId: uuid('thread_id').notNull().unique(),
	enabledBy: uuid('enabled_by').notNull(),
	enabledAt: timestamp('enabled_at', { withTimezone: true }).defaultNow().notNull(),
})

export const WikiDatabase = defineDatabase({
	schema: { wikiPosts },
})

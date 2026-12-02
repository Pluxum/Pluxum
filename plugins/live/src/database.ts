import { pgTable, timestamp, uuid } from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** Active and ended live threads with automatic end-of-session recap post link. */
export const liveThreads = pgTable('live_threads', {
	threadId: uuid('thread_id').primaryKey(),
	startedBy: uuid('started_by').notNull(),
	startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
	endedAt: timestamp('ended_at', { withTimezone: true }),
	recapPostId: uuid('recap_post_id'),
})

export const LiveDatabase = defineDatabase({
	schema: { liveThreads },
})

import { integer, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** Threads explicitly opted into treehole anonymous mode. */
export const anonymousThreads = pgTable('anonymous_threads', {
	threadId: uuid('thread_id').primaryKey(),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/** Per-thread deterministic alias assignment mapping `(threadId, userId) <-> aliasNumber`. */
export const anonymousAliases = pgTable(
	'anonymous_aliases',
	{
		threadId: uuid('thread_id').notNull(),
		userId: uuid('user_id').notNull(),
		aliasNumber: integer('alias_number').notNull(),
		codename: text('codename').notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.threadId, table.userId] }),
		unique('anonymous_aliases_thread_num_uidx').on(table.threadId, table.aliasNumber),
	],
)

export const AnonymousDatabase = defineDatabase({
	schema: { anonymousThreads, anonymousAliases },
})

// Server-only: the trust plugin's own managed database.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { integer, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const trustSchema = pluginSchema('trust')

/** Per-user reading stats, computed TL0-TL3 level, and optional admin override. */
export const trustProfiles = trustSchema.table('trust_profiles', {
	userId: uuid('user_id').primaryKey(),
	level: integer('level').notNull().default(0),
	pinnedLevel: integer('pinned_level'),
	threadsEntered: integer('threads_entered').notNull().default(0),
	readSeconds: integer('read_seconds').notNull().default(0),
	visitDays: integer('visit_days').notNull().default(0),
	lastVisitDay: text('last_visit_day'),
	/** Bounds the reading time the next heartbeat may credit. */
	lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

/** The threads a member has been seen reading, so each counts once. */
export const trustReadThreads = trustSchema.table(
	'read_threads',
	{
		userId: uuid('user_id').notNull(),
		threadId: uuid('thread_id').notNull(),
	},
	(table) => [primaryKey({ columns: [table.userId, table.threadId] })],
)

export const trustTables = { trustProfiles, trustReadThreads }
export type TrustTables = typeof trustTables

// Server-only: the digest plugin's own managed database.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { boolean, integer, timestamp, uuid } from 'drizzle-orm/pg-core'

export const digestSchema = pluginSchema('digest')

/** Per member: when they were here, the recap card they have open, and their digest mail. */
export const digestState = digestSchema.table('digest_state', {
	userId: uuid('user_id').primaryKey(),
	/** Null until their browser first reports them. */
	lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
	/** The open card covers `away_since` to `returned_at`; both null while there is none. */
	awaySince: timestamp('away_since', { withTimezone: true }),
	returnedAt: timestamp('returned_at', { withTimezone: true }),
	/** When the latest card was opened, dismissed or not: cards keep a distance from each other. */
	lastRecapAt: timestamp('last_recap_at', { withTimezone: true }),
	weeklyEnabled: boolean('weekly_enabled').notNull().default(true),
	lastEmailedAt: timestamp('last_emailed_at', { withTimezone: true }),
	/** Digest mails sent since they were last here; each one doubles the wait for the next. */
	unansweredEmails: integer('unanswered_emails').notNull().default(0),
})

export const digestTables = { digestState }
export type DigestTables = typeof digestTables

// Server-only: the digest plugin's own managed database.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { boolean, timestamp, uuid } from 'drizzle-orm/pg-core'

export const digestSchema = pluginSchema('digest')

/** Per-user away watermark, dismissal timestamp, and weekly email digest opt-in state. */
export const digestState = digestSchema.table('digest_state', {
	userId: uuid('user_id').primaryKey(),
	lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
	awaySince: timestamp('away_since', { withTimezone: true }),
	dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
	weeklyEnabled: boolean('weekly_enabled').notNull().default(true),
	lastEmailedAt: timestamp('last_emailed_at', { withTimezone: true }),
})

export const digestTables = { digestState }
export type DigestTables = typeof digestTables

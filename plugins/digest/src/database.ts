import { boolean, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** Per-user away watermark, dismissal timestamp, and weekly email digest opt-in state. */
export const digestState = pgTable('digest_state', {
	userId: uuid('user_id').primaryKey(),
	lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
	awaySince: timestamp('away_since', { withTimezone: true }),
	dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
	weeklyEnabled: boolean('weekly_enabled').notNull().default(true),
	lastEmailedAt: timestamp('last_emailed_at', { withTimezone: true }),
})

export const DigestDatabase = defineDatabase({
	schema: { digestState },
})

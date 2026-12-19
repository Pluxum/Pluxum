// Server-only. Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
// Rows refer to the forum core's users by their stable IDs only; no foreign keys across plugins.
import { pluginSchema } from '@pluxum/sdk'
import { index, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const pushSchema = pluginSchema('push') // PostgreSQL schema `plugin_push`

/** One browser that asked for push notices: its push service address and encryption keys. */
export const pushSubscriptions = pushSchema.table(
	'push_subscriptions',
	{
		/** The push service URL; one browser profile has one, so it identifies the subscription. */
		endpoint: text('endpoint').primaryKey(),
		userId: uuid('user_id').notNull(),
		p256dh: text('p256dh').notNull(),
		auth: text('auth').notNull(),
		/** The language the browser showed the forum in when it subscribed: notices are worded in it. */
		locale: text('locale').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('push_subscriptions_user_idx').on(table.userId, table.createdAt)],
)

export const pushTables = { pushSubscriptions }
export type PushTables = typeof pushTables

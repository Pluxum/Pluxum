// Server-only. Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
// Rows refer to the forum core's users, threads and posts by their stable IDs only; no foreign keys across plugins.
import { pluginSchema } from '@pluxum/sdk'
import { index, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const notificationsSchema = pluginSchema('notifications') // PostgreSQL schema `plugin_notifications`

export const notifications = notificationsSchema.table(
	'notifications',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		recipientId: uuid('recipient_id').notNull(),
		kind: text('kind').notNull(),
		title: text('title').notNull(),
		body: text('body'),
		path: text('path'),
		threadId: uuid('thread_id'),
		postId: uuid('post_id'),
		actorId: uuid('actor_id'),
		readAt: timestamp('read_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		// What `title` says as data, so a client can word it in its own language (nullable: older rows).
		titleKey: text('title_key'),
		titleParams: jsonb('title_params').$type<Record<string, string | number>>(),
	},
	(table) => [
		index('notifications_recipient_created_idx').on(table.recipientId, table.createdAt),
		index('notifications_recipient_read_idx').on(table.recipientId, table.readAt),
	],
)

export const notificationsTables = { notifications }
export type NotificationsTables = typeof notificationsTables

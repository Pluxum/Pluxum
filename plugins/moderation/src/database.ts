// Server-only: the moderation plugin's own managed database in `plugin_moderation`. Rows refer to
// the forum core's users, threads and posts by their stable IDs only; there are no foreign keys
// across plugins.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { index, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const moderationSchema = pluginSchema('moderation')

export const reports = moderationSchema.table(
	'reports',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		reporterId: uuid('reporter_id').notNull(),
		targetType: text('target_type').$type<'post' | 'thread' | 'message'>().notNull(),
		targetId: uuid('target_id').notNull(),
		threadId: uuid('thread_id'),
		postId: uuid('post_id'),
		targetAuthorId: uuid('target_author_id'),
		targetExcerpt: text('target_excerpt'),
		reason: text('reason').notNull(),
		status: text('status').$type<'open' | 'resolved' | 'dismissed'>().default('open').notNull(),
		resolutionNote: text('resolution_note'),
		resolvedBy: uuid('resolved_by'),
		resolvedAt: timestamp('resolved_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('reports_status_created_idx').on(table.status, table.createdAt),
		index('reports_target_idx').on(table.targetType, table.targetId),
	],
)

export const bans = moderationSchema.table('bans', {
	userId: uuid('user_id').primaryKey(),
	reason: text('reason').notNull(),
	bannedBy: uuid('banned_by').notNull(),
	expiresAt: timestamp('expires_at', { withTimezone: true }),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	revokedAt: timestamp('revoked_at', { withTimezone: true }),
	revokedBy: uuid('revoked_by'),
})

export const moderationLogs = moderationSchema.table(
	'moderation_logs',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		actorId: uuid('actor_id').notNull(),
		action: text('action').notNull(),
		targetType: text('target_type').notNull(),
		targetId: uuid('target_id').notNull(),
		detail: text('detail'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('moderation_logs_created_idx').on(table.createdAt)],
)

export const moderationTables = { reports, bans, moderationLogs }
export type ModerationTables = typeof moderationTables

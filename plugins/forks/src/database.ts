// Server-only: the forks plugin's own managed database.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { index, integer, timestamp, uuid } from 'drizzle-orm/pg-core'

export const forksSchema = pluginSchema('forks')

/** Bidirectional links between a source post and the thread forked from it. */
export const forks = forksSchema.table(
	'forks',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		sourceThreadId: uuid('source_thread_id').notNull(),
		sourcePostId: uuid('source_post_id').notNull(),
		sourcePostNumber: integer('source_post_number').notNull(),
		sourceCategoryId: uuid('source_category_id').notNull(),
		targetThreadId: uuid('target_thread_id').notNull().unique(),
		targetCategoryId: uuid('target_category_id').notNull(),
		createdBy: uuid('created_by').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('forks_source_post_idx').on(table.sourcePostId),
		index('forks_source_thread_idx').on(table.sourceThreadId),
	],
)

export const forksTables = { forks }
export type ForksTables = typeof forksTables

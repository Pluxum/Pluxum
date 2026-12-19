// Server-only: the tags plugin's own managed database. Rows refer to the forum core's threads and
// categories by their stable IDs only; there are no foreign keys across plugins.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { index, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const tagsSchema = pluginSchema('tags')

/** A topic: `key` is how spellings are told apart (`tagKey`), `name` the first spelling used. */
export const tags = tagsSchema.table(
	'tags',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		key: text('key').notNull().unique(),
		name: text('name').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('tags_last_used_idx').on(table.lastUsedAt)],
)

/**
 * A thread filed under a topic, from what its opening post says now. The thread's category and
 * times are copied here so a topic's page can be filtered by what the reader may see and sorted
 * without asking the core first; moves and replies keep them current.
 */
export const threadTags = tagsSchema.table(
	'thread_tags',
	{
		threadId: uuid('thread_id').notNull(),
		tagId: uuid('tag_id').notNull(),
		categoryId: uuid('category_id').notNull(),
		threadCreatedAt: timestamp('thread_created_at', { withTimezone: true }).notNull(),
		lastPostAt: timestamp('last_post_at', { withTimezone: true }).notNull(),
		taggedAt: timestamp('tagged_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.threadId, table.tagId] }),
		index('thread_tags_tag_active_idx').on(table.tagId, table.lastPostAt),
		index('thread_tags_tag_new_idx').on(table.tagId, table.threadCreatedAt),
		index('thread_tags_tagged_idx').on(table.taggedAt),
	],
)

export const tagsTables = { tags, threadTags }
export type TagsTables = typeof tagsTables

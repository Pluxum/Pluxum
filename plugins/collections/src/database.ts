// Server-only: the collections plugin's own managed database. Rows refer to the forum core's users,
// threads and categories by their stable IDs only; there are no foreign keys across plugins.
import { boolean, index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** A member's named list of threads; anyone may see a public one, only its owner a private one. */
export const collections = pgTable(
	'collections',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		ownerId: uuid('owner_id').notNull(),
		name: text('name').notNull(),
		description: text('description').notNull().default(''),
		public: boolean('public').notNull().default(true),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		/** When it was renamed or last got a thread. */
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('collections_owner_idx').on(table.ownerId, table.createdAt)],
)

/**
 * A thread in a collection. Its category is copied here, so a page shows only what the reader may
 * see and pages exactly; moves keep it current.
 */
export const collectionItems = pgTable(
	'collection_items',
	{
		collectionId: uuid('collection_id').notNull(),
		threadId: uuid('thread_id').notNull(),
		categoryId: uuid('category_id').notNull(),
		addedAt: timestamp('added_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.collectionId, table.threadId] }),
		index('collection_items_added_idx').on(table.collectionId, table.addedAt),
		index('collection_items_thread_idx').on(table.threadId),
	],
)

/** Someone following a public collection, told when a thread is added to it. */
export const collectionFollows = pgTable(
	'collection_follows',
	{
		collectionId: uuid('collection_id').notNull(),
		userId: uuid('user_id').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.collectionId, table.userId] }),
		index('collection_follows_user_idx').on(table.userId),
	],
)

export const CollectionsDatabase = defineDatabase({
	schema: { collections, collectionItems, collectionFollows },
})

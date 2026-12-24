// Server-only. Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { boolean, customType, index, text, timestamp, uuid } from 'drizzle-orm/pg-core'

const tsvector = customType<{ data: string }>({
	dataType() {
		return 'tsvector'
	},
})

export const searchSchema = pluginSchema('search')

export const searchDocuments = searchSchema.table(
	'search_documents',
	{
		postId: uuid('post_id').primaryKey(),
		threadId: uuid('thread_id').notNull(),
		categoryId: uuid('category_id').notNull(),
		authorId: uuid('author_id').notNull(),
		opening: boolean('opening').notNull(),
		title: text('title').notNull(),
		plainBody: text('plain_body').notNull(),
		titleTokens: text('title_tokens').notNull(),
		bodyTokens: text('body_tokens').notNull(),
		contentHash: text('content_hash').notNull().default(''),
		searchVector: tsvector('search_vector').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
	},
	(table) => [
		index('search_documents_vector_idx').using('gin', table.searchVector),
		index('search_documents_thread_idx').on(table.threadId),
		index('search_documents_category_created_idx').on(table.categoryId, table.createdAt),
	],
)

export const searchTables = { searchDocuments }
export type SearchTables = typeof searchTables

// Server-only: the annotations plugin's own managed database in `plugin_annotations`.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { index, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const annotationsSchema = pluginSchema('annotations')

/** Inline text-selection annotations attached to posts. */
export const annotations = annotationsSchema.table(
	'annotations',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		threadId: uuid('thread_id').notNull(),
		postId: uuid('post_id').notNull(),
		categoryId: uuid('category_id').notNull(),
		authorId: uuid('author_id').notNull(),
		quoteText: text('quote_text').notNull(),
		prefix: text('prefix').notNull().default(''),
		suffix: text('suffix').notNull().default(''),
		body: text('body').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
	},
	(table) => [
		index('annotations_thread_post_idx').on(table.threadId, table.postId, table.createdAt),
	],
)

export const annotationsTables = { annotations }
export type AnnotationsTables = typeof annotationsTables

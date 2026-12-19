// Server-only: the attachments plugin's own managed database. Rows refer to the forum core's
// users and posts by their stable IDs only; there are no foreign keys across plugins.
// drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { index, integer, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const attachmentsSchema = pluginSchema('attachments')

const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull()

export const attachments = attachmentsSchema.table('attachments', {
	id: uuid('id').defaultRandom().primaryKey(),
	uploaderId: uuid('uploader_id').notNull(),
	/** `'avatar'` or `'attachment'`. */
	purpose: text('purpose').notNull(),
	/** Object key in `ctx.storage`. */
	objectKey: text('object_key').notNull().unique(),
	filename: text('filename').notNull(),
	contentType: text('content_type').notNull(),
	size: integer('size').notNull(),
	sha256: text('sha256').notNull(),
	createdAt: createdAt(),
})

export const userAvatars = attachmentsSchema.table('user_avatars', {
	userId: uuid('user_id').primaryKey(),
	attachmentId: uuid('attachment_id')
		.notNull()
		.references(() => attachments.id, { onDelete: 'cascade' }),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const postAttachments = attachmentsSchema.table(
	'post_attachments',
	{
		postId: uuid('post_id').notNull(),
		attachmentId: uuid('attachment_id')
			.notNull()
			.references(() => attachments.id, { onDelete: 'cascade' }),
		position: integer('position').notNull().default(0),
	},
	(table) => [
		primaryKey({ columns: [table.postId, table.attachmentId] }),
		index('post_attachments_post_idx').on(table.postId, table.position),
	],
)

export const attachmentsTables = { attachments, userAvatars, postAttachments }
export type AttachmentsTables = typeof attachmentsTables

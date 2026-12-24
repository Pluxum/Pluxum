// Server-only: the messages plugin's own managed database in `plugin_messages`. Rows refer to
// the forum core's users by their stable IDs only; there are no foreign keys across plugins.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { bigint, index, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

export const messagesSchema = pluginSchema('messages')

/** A private conversation: two people (`direct`) or a small group with a name and an owner. */
export const conversations = messagesSchema.table(
	'conversations',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		kind: text('kind', { enum: ['direct', 'group'] }).notNull(),
		/** A group's name; empty for a direct conversation. */
		title: text('title').notNull().default(''),
		/** Who started it; for a group, the one who may rename it and add or remove people. */
		ownerId: uuid('owner_id').notNull(),
		/** The two people of a direct conversation, sorted (`<id>:<id>`), so a pair has one. */
		directKey: text('direct_key'),
		/** `seq` of the newest message; orders the conversation list. */
		lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [uniqueIndex('conversations_direct_key_idx').on(table.directKey)],
)

export const members = messagesSchema.table(
	'conversation_members',
	{
		conversationId: uuid('conversation_id').notNull(),
		userId: uuid('user_id').notNull(),
		/** `seq` of the newest message the member has seen. */
		lastReadSeq: bigint('last_read_seq', { mode: 'number' }).notNull().default(0),
		joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.conversationId, table.userId] }),
		index('conversation_members_user_idx').on(table.userId),
	],
)

export const messages = messagesSchema.table(
	'messages',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		/** Increases with every message across all conversations: the cursor of reads and polls. */
		seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity().notNull().unique(),
		conversationId: uuid('conversation_id').notNull(),
		authorId: uuid('author_id').notNull(),
		body: text('body').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('messages_conversation_idx').on(table.conversationId, table.seq)],
)

/** Who may start a conversation with a member. No row means the default: everyone. */
export const messageSettings = messagesSchema.table('message_settings', {
	userId: uuid('user_id').primaryKey(),
	allow: text('allow', { enum: ['everyone', 'following', 'nobody'] }).notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

/** A member blocking another from messaging them or adding them to groups. */
export const blocks = messagesSchema.table(
	'blocks',
	{
		blockerId: uuid('blocker_id').notNull(),
		blockedId: uuid('blocked_id').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.blockerId, table.blockedId] }),
		index('blocks_blocked_idx').on(table.blockedId),
	],
)

export const messagesTables = { conversations, members, messages, messageSettings, blocks }
export type MessagesTables = typeof messagesTables

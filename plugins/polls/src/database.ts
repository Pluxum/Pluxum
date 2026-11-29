// Server-only: the polls plugin's own managed database. Rows refer to the forum core's threads,
// posts and users by their stable IDs only; there are no foreign keys across plugins.
import {
	boolean,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uuid,
} from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** A poll on a thread's opening post; a thread has at most one. */
export const polls = pgTable('polls', {
	threadId: uuid('thread_id').primaryKey(),
	/** The opening post it shows under. */
	postId: uuid('post_id').notNull().unique(),
	authorId: uuid('author_id').notNull(),
	/** Empty when the thread's title or text asks the question. */
	question: text('question').notNull().default(''),
	multiple: boolean('multiple').notNull().default(false),
	/** Whether anyone may see who chose what. */
	publicVoters: boolean('public_voters').notNull().default(false),
	closesAt: timestamp('closes_at', { withTimezone: true }),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/** The choices of a poll, in the order they were written (`position` from 0). */
export const pollOptions = pgTable(
	'poll_options',
	{
		threadId: uuid('thread_id').notNull(),
		position: integer('position').notNull(),
		text: text('text').notNull(),
	},
	(table) => [primaryKey({ columns: [table.threadId, table.position] })],
)

/** One member's choice; a multiple-choice poll has one row per option chosen. */
export const pollVotes = pgTable(
	'poll_votes',
	{
		threadId: uuid('thread_id').notNull(),
		userId: uuid('user_id').notNull(),
		position: integer('position').notNull(),
		votedAt: timestamp('voted_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.threadId, table.userId, table.position] }),
		index('poll_votes_option_idx').on(table.threadId, table.position, table.votedAt),
		index('poll_votes_user_idx').on(table.userId),
	],
)

export const PollsDatabase = defineDatabase({
	schema: { polls, pollOptions, pollVotes },
})

// Server-only. Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
// Rows refer to the forum core's threads, posts and users by their stable IDs only; no foreign keys across plugins.
import { pluginSchema } from '@pluxum/sdk'
import {
	boolean,
	index,
	integer,
	primaryKey,
	text,
	timestamp,
	unique,
	uuid,
} from 'drizzle-orm/pg-core'

export const modesSchema = pluginSchema('modes') // PostgreSQL schema `plugin_modes`

// ── polls ──

/** A poll on a thread's opening post; a thread has at most one. */
export const polls = modesSchema.table('polls', {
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
export const pollOptions = modesSchema.table(
	'poll_options',
	{
		threadId: uuid('thread_id').notNull(),
		position: integer('position').notNull(),
		text: text('text').notNull(),
	},
	(table) => [primaryKey({ columns: [table.threadId, table.position] })],
)

/** One member's choice; a multiple-choice poll has one row per option chosen. */
export const pollVotes = modesSchema.table(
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

// ── wiki ──

/** Opening posts marked as collaborative Wiki pages. */
export const wikiPosts = modesSchema.table('wiki_posts', {
	postId: uuid('post_id').primaryKey(),
	threadId: uuid('thread_id').notNull().unique(),
	enabledBy: uuid('enabled_by').notNull(),
	enabledAt: timestamp('enabled_at', { withTimezone: true }).defaultNow().notNull(),
})

// ── live ──

/** Active and ended live threads with automatic end-of-session recap post link. */
export const liveThreads = modesSchema.table('live_threads', {
	threadId: uuid('thread_id').primaryKey(),
	startedBy: uuid('started_by').notNull(),
	startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
	endedAt: timestamp('ended_at', { withTimezone: true }),
	recapPostId: uuid('recap_post_id'),
})

// ── schedule ──

/** Threads/replies queued for future publication. */
export const scheduledPosts = modesSchema.table(
	'scheduled_posts',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		authorId: uuid('author_id').notNull(),
		anonymous: boolean('anonymous').notNull().default(false),
		kind: text('kind').notNull(),
		categoryId: uuid('category_id'),
		threadId: uuid('thread_id'),
		title: text('title'),
		body: text('body').notNull(),
		scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
		claimedAt: timestamp('claimed_at', { withTimezone: true }),
		publishedAt: timestamp('published_at', { withTimezone: true }),
		publishedThreadId: uuid('published_thread_id'),
		publishedPostId: uuid('published_post_id'),
		status: text('status').notNull().default('pending'),
		/** JSON of the last refusal: message, key and params. */
		error: text('error'),
		/** Set after a refusal that waiting can lift. */
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('scheduled_posts_due_idx').on(table.status, table.scheduledAt),
		index('scheduled_posts_author_idx').on(table.authorId, table.scheduledAt),
	],
)

/** Sealed opening post bodies revealed only once `unlockAt` is reached. */
export const timeCapsules = modesSchema.table(
	'time_capsules',
	{
		postId: uuid('post_id').primaryKey(),
		threadId: uuid('thread_id').notNull(),
		authorId: uuid('author_id').notNull(),
		sealedBody: text('sealed_body').notNull(),
		unlockAt: timestamp('unlock_at', { withTimezone: true }).notNull(),
		unlockedAt: timestamp('unlocked_at', { withTimezone: true }),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
		/** Given up on: the post may be edited again and the author can read the sealed text. */
		failedAt: timestamp('failed_at', { withTimezone: true }),
		error: text('error'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('time_capsules_unlock_idx').on(table.unlockedAt, table.unlockAt),
		index('time_capsules_thread_idx').on(table.threadId),
	],
)

/** Users subscribed to an unlock notification for a time capsule. */
export const capsuleSubscribers = modesSchema.table(
	'capsule_subscribers',
	{
		postId: uuid('post_id').notNull(),
		userId: uuid('user_id').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [primaryKey({ columns: [table.postId, table.userId] })],
)

// ── anonymous ──

/** Threads explicitly opted into treehole anonymous mode. */
export const anonymousThreads = modesSchema.table('anonymous_threads', {
	threadId: uuid('thread_id').primaryKey(),
	/** Only ever grows: a number is not handed out again after its holder leaves. */
	nextAlias: integer('next_alias').notNull().default(1),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/** Per-thread deterministic alias assignment mapping `(threadId, userId) <-> aliasNumber`. */
export const anonymousAliases = modesSchema.table(
	'anonymous_aliases',
	{
		threadId: uuid('thread_id').notNull(),
		userId: uuid('user_id').notNull(),
		aliasNumber: integer('alias_number').notNull(),
		codename: text('codename').notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.threadId, table.userId] }),
		unique('anonymous_aliases_thread_num_uidx').on(table.threadId, table.aliasNumber),
	],
)

export const modesTables = {
	polls,
	pollOptions,
	pollVotes,
	wikiPosts,
	liveThreads,
	scheduledPosts,
	timeCapsules,
	capsuleSubscribers,
	anonymousThreads,
	anonymousAliases,
}
export type ModesTables = typeof modesTables

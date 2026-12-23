// Server-only. Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { index, integer, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const activitypubSchema = pluginSchema('activitypub')

/** Per-user RSA-2048 key pairs used to sign outgoing ActivityPub requests. */
export const apKeys = activitypubSchema.table('ap_keys', {
	userId: uuid('user_id').primaryKey(),
	publicKeyPem: text('public_key_pem').notNull(),
	privateKeyPem: text('private_key_pem').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/** Remote actors following a local Pluxum member. */
export const apFollowers = activitypubSchema.table(
	'ap_followers',
	{
		userId: uuid('user_id').notNull(),
		actorUri: text('actor_uri').notNull(),
		inboxUri: text('inbox_uri').notNull(),
		sharedInboxUri: text('shared_inbox_uri'),
		acceptedAt: timestamp('accepted_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [primaryKey({ columns: [table.userId, table.actorUri] })],
)

/** Remote actors followed by a local Pluxum member. */
export const apFollowing = activitypubSchema.table(
	'ap_following',
	{
		userId: uuid('user_id').notNull(),
		actorUri: text('actor_uri').notNull(),
		inboxUri: text('inbox_uri').notNull(),
		status: text('status').notNull().default('pending'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		followId: text('follow_id'),
	},
	(table) => [primaryKey({ columns: [table.userId, table.actorUri] })],
)

/** Notes that were sent to followers' servers: only those are ever updated or withdrawn there. */
export const apObjects = activitypubSchema.table(
	'ap_objects',
	{
		objectUri: text('object_uri').primaryKey(),
		postId: uuid('post_id'),
		threadId: uuid('thread_id'),
		direction: text('direction').notNull(),
		actorUri: text('actor_uri').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('ap_objects_post_idx').on(table.postId),
		index('ap_objects_thread_idx').on(table.threadId),
	],
)

/** Delivery queue for outgoing ActivityPub activities. */
export const apDeliveries = activitypubSchema.table(
	'ap_deliveries',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		userId: uuid('user_id'),
		keyId: text('key_id'),
		inboxUri: text('inbox_uri').notNull(),
		activityJson: text('activity_json').notNull(),
		attempts: integer('attempts').notNull().default(0),
		status: text('status').notNull().default('pending'),
		lastError: text('last_error'),
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('ap_deliveries_due_idx').on(table.status, table.nextAttemptAt)],
)

export const activitypubTables = {
	apKeys,
	apFollowers,
	apFollowing,
	apDeliveries,
	apObjects,
}
export type ActivityPubTables = typeof activitypubTables

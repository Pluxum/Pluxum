// Server-only: the forum core's managed database. Extension plugins never import these tables;
// they keep their own and refer to the stable IDs (userId / threadId / postId) published in DTOs.
import { resolve } from 'node:path'
import type { CategoryI18n, RoleI18n } from '@pluxum/domain'
import { pluginSchema } from '@pluxum/sdk'
import {
	type AnyPgColumn,
	boolean,
	customType,
	index,
	integer,
	jsonb,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from 'drizzle-orm/pg-core'

export const coreSchema = pluginSchema('core')
export const CORE_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations/core')

const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull()

const bytea = customType<{ data: Uint8Array }>({
	dataType() {
		return 'bytea'
	},
})

export const users = coreSchema.table('users', {
	id: uuid('id').defaultRandom().primaryKey(),
	/** Monotonic account number (`1`, `2`, …); drives fallback handles (`u1`, `u2`, …). */
	number: integer('number').generatedByDefaultAsIdentity().notNull().unique(),
	/** Unique lowercase URL handle (`/u/:handle`). */
	handle: text('handle').notNull().unique(),
	/** Identity provider subject (OIDC `sub` from M2 on); unique per account. */
	subject: text('subject').notNull().unique(),
	displayName: text('display_name').notNull(),
	/**
	 * Verified address the identity provider gave at the latest login, for notification mail.
	 * Never part of a DTO; null when the provider shares none.
	 */
	email: text('email'),
	/**
	 * The default picture (PNG), drawn when the account is created. Null for accounts older than
	 * this column until theirs is first asked for; an uploaded picture is the attachments plugin's.
	 */
	avatar: bytea('avatar'),
	createdAt: createdAt(),
})

/**
 * Every role, the built-in ones included (their weight and parents are fixed in code; the rows
 * hold their name and badge). Multiple custom roles may share a weight tier.
 */
export const roles = coreSchema.table('roles', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	description: text('description').notNull().default(''),
	i18n: jsonb('i18n').$type<RoleI18n>().notNull().default({}),
	weight: integer('weight').notNull(),
	/** Roles this one inherits from. */
	parents: jsonb('parents').$type<string[]>().notNull().default([]),
	/** Badge colour (`#rrggbb`); null for the default. */
	color: text('color'),
	/** Whether holders show it as a badge. */
	badge: boolean('badge').notNull().default(false),
	createdAt: createdAt(),
})

/** What a role allows or denies, everywhere (`category_id` null) or in one category. */
export const roleGrants = coreSchema.table(
	'role_grants',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		roleId: text('role_id')
			.notNull()
			.references(() => roles.id, { onDelete: 'cascade' }),
		/** A permission node or a wildcard pattern (`thread.*`, `*`). */
		node: text('node').notNull(),
		categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'cascade' }),
		value: boolean('value').notNull(),
	},
	(table) => [
		unique('role_grants_key').on(table.roleId, table.node, table.categoryId).nullsNotDistinct(),
	],
)

/** Roles assigned to accounts (`guest` and `member` are implied and never stored). */
export const userRoles = coreSchema.table(
	'user_roles',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		role: text('role')
			.notNull()
			.references(() => roles.id, { onDelete: 'cascade' }),
		/** Only inside this category; null globally. */
		categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'cascade' }),
		/** When the assignment lapses; null for a lasting one. */
		expiresAt: timestamp('expires_at', { withTimezone: true }),
	},
	(table) => [
		unique('user_roles_key').on(table.userId, table.role, table.categoryId).nullsNotDistinct(),
		index('user_roles_role_idx').on(table.role),
	],
)

/** An account's own grants, checked before any of its roles'. They may lapse. */
export const userGrants = coreSchema.table(
	'user_grants',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		node: text('node').notNull(),
		categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'cascade' }),
		value: boolean('value').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }),
	},
	(table) => [
		unique('user_grants_key').on(table.userId, table.node, table.categoryId).nullsNotDistinct(),
	],
)

export const categories = coreSchema.table('categories', {
	id: uuid('id').defaultRandom().primaryKey(),
	slug: text('slug').notNull().unique(),
	name: text('name').notNull(),
	description: text('description').notNull().default(''),
	i18n: jsonb('i18n').$type<CategoryI18n>().notNull().default({}),
	position: integer('position').notNull().default(0),
	/** `board` holds titled topics; `stream` holds notes and stays out of category navigation. */
	kind: text('kind', { enum: ['board', 'stream'] })
		.notNull()
		.default('board'),
	// Counters cover visible (not deleted) threads and posts and change with them in one transaction.
	threadCount: integer('thread_count').notNull().default(0),
	postCount: integer('post_count').notNull().default(0),
	/** New threads here are anonymous, as the anonymity policy last said (see `protectThreads`). */
	defaultAnonymous: boolean('default_anonymous').notNull().default(false),
	createdAt: createdAt(),
})

export const threads = coreSchema.table(
	'threads',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		/** Monotonic thread number starting at 1001 (`/t/1001-...`). */
		number: integer('number').generatedByDefaultAsIdentity({ startWith: 1001 }).notNull().unique(),
		/** Concise ASCII slug derived from `title`, or `""` for non-ASCII titles. */
		slug: text('slug').notNull().default(''),
		/** Highest floor number assigned in this thread (`1` for the opening post; never decrements). */
		postSeq: integer('post_seq').notNull().default(1),
		categoryId: uuid('category_id')
			.notNull()
			.references(() => categories.id),
		authorId: uuid('author_id')
			.notNull()
			.references(() => users.id),
		title: text('title').notNull(),
		anonymous: boolean('anonymous').notNull().default(false),
		pinned: boolean('pinned').notNull().default(false),
		locked: boolean('locked').notNull().default(false),
		/** Visible posts after the opening post. */
		replyCount: integer('reply_count').notNull().default(0),
		/** Interaction points extensions add (likes, ...); counts towards "hot" with the replies. */
		engagement: integer('engagement').notNull().default(0),
		createdAt: createdAt(),
		lastPostAt: timestamp('last_post_at', { withTimezone: true }).defaultNow().notNull(),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
	},
	(table) => [
		index('threads_listing_idx').on(table.categoryId, table.pinned, table.lastPostAt),
		index('threads_activity_idx').on(table.categoryId, table.lastPostAt),
		index('threads_author_idx').on(table.authorId, table.createdAt),
	],
)

export const posts = coreSchema.table(
	'posts',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		threadId: uuid('thread_id')
			.notNull()
			.references(() => threads.id),
		/** 1-based floor number inside the thread (`1` for the opening post). */
		number: integer('number').notNull().default(1),
		/** The top-level post of the same thread this one replies inside; null for a top-level post. */
		parentId: uuid('parent_id').references((): AnyPgColumn => posts.id),
		/** Author of the reply this one answers inside the floor, when it answered a reply. */
		replyToId: uuid('reply_to_id').references(() => users.id),
		authorId: uuid('author_id')
			.notNull()
			.references(() => users.id),
		/** Source text as written; rendering is a separate pipeline (M3). */
		body: text('body').notNull(),
		/** The opening post carries the thread body and is removed only with its thread. */
		opening: boolean('opening').notNull().default(false),
		createdAt: createdAt(),
		editedAt: timestamp('edited_at', { withTimezone: true }),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
	},
	(table) => [
		index('posts_thread_idx').on(table.threadId, table.createdAt),
		index('posts_thread_parent_idx').on(table.threadId, table.parentId, table.createdAt),
		uniqueIndex('posts_thread_number_idx').on(table.threadId, table.number),
		index('posts_author_idx').on(table.authorId, table.createdAt),
		index('posts_created_idx').on(table.createdAt),
	],
)

/** The body a post had before each edit. */
export const postRevisions = coreSchema.table(
	'post_revisions',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		postId: uuid('post_id')
			.notNull()
			.references(() => posts.id),
		editorId: uuid('editor_id')
			.notNull()
			.references(() => users.id),
		body: text('body').notNull(),
		/** Who withdrew this version from the public history; null while it is shown. */
		hiddenBy: text('hidden_by', { enum: ['author', 'moderator'] }),
		createdAt: createdAt(),
	},
	(table) => [index('post_revisions_post_idx').on(table.postId, table.createdAt)],
)

export const coreTables = {
	users,
	roles,
	roleGrants,
	userRoles,
	userGrants,
	categories,
	threads,
	posts,
	postRevisions,
}

export type CoreTables = typeof coreTables

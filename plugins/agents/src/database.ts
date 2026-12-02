import {
	boolean,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from 'drizzle-orm/pg-core'
import { defineDatabase } from '@pluxel/services/pg'

/** Bot accounts linked to an owning forum member. */
export const botAccounts = pgTable('bot_accounts', {
	userId: uuid('user_id').primaryKey(),
	ownerId: uuid('owner_id').notNull(),
	description: text('description').notNull().default(''),
	modelLabel: text('model_label').notNull().default(''),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/** Personal access tokens (`plx_...`) stored strictly by SHA-256 hash. */
export const accessTokens = pgTable(
	'access_tokens',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		userId: uuid('user_id').notNull(),
		name: text('name').notNull(),
		tokenPrefix: text('token_prefix').notNull(),
		tokenHash: text('token_hash').notNull(),
		scopes: jsonb('scopes').$type<string[]>().notNull(),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex('access_tokens_hash_uidx').on(table.tokenHash),
		index('access_tokens_user_idx').on(table.userId),
	],
)

/** Signed HMAC-SHA256 outgoing webhook subscriptions. */
export const webhooks = pgTable(
	'webhooks',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		ownerId: uuid('owner_id').notNull(),
		url: text('url').notNull(),
		secret: text('secret').notNull(),
		events: jsonb('events').$type<string[]>().notNull(),
		enabled: boolean('enabled').notNull().default(true),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('webhooks_owner_idx').on(table.ownerId)],
)

/** Cached AI summaries and translations keyed cleanly by entity + version. */
export const aiCache = pgTable('ai_cache', {
	cacheKey: text('cache_key').primaryKey(),
	kind: text('kind').notNull(),
	resultText: text('result_text').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const AgentsDatabase = defineDatabase({
	schema: { botAccounts, accessTokens, webhooks, aiCache },
})

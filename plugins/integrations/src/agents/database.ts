// Server-only: the agents plugin's own managed database.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import {
	boolean,
	index,
	integer,
	jsonb,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from 'drizzle-orm/pg-core'

export const agentsSchema = pluginSchema('agents')

/** Bot accounts linked to an owning forum member. */
export const botAccounts = agentsSchema.table('bot_accounts', {
	userId: uuid('user_id').primaryKey(),
	ownerId: uuid('owner_id').notNull(),
	description: text('description').notNull().default(''),
	modelLabel: text('model_label').notNull().default(''),
	disabledAt: timestamp('disabled_at', { withTimezone: true }),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/** Personal access tokens (`plx_...`) stored strictly by SHA-256 hash. */
export const accessTokens = agentsSchema.table(
	'access_tokens',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		userId: uuid('user_id').notNull(),
		name: text('name').notNull(),
		tokenPrefix: text('token_prefix').notNull(),
		tokenHash: text('token_hash').notNull(),
		scopes: jsonb('scopes').$type<string[]>().notNull(),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		expiresAt: timestamp('expires_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex('access_tokens_hash_uidx').on(table.tokenHash),
		index('access_tokens_user_idx').on(table.userId),
	],
)

/** Signed HMAC-SHA256 outgoing webhook subscriptions. */
export const webhooks = agentsSchema.table(
	'webhooks',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		ownerId: uuid('owner_id').notNull(),
		url: text('url').notNull(),
		secret: text('secret').notNull(),
		events: jsonb('events').$type<string[]>().notNull(),
		enabled: boolean('enabled').notNull().default(true),
		consecutiveFailures: integer('consecutive_failures').notNull().default(0),
		lastError: text('last_error'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('webhooks_owner_idx').on(table.ownerId)],
)

/** Cached AI summaries and translations keyed cleanly by entity + version. */
export const aiCache = agentsSchema.table('ai_cache', {
	cacheKey: text('cache_key').primaryKey(),
	kind: text('kind').notNull(),
	resultText: text('result_text').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const agentsTables = { botAccounts, accessTokens, webhooks, aiCache }
export type AgentsTables = typeof agentsTables

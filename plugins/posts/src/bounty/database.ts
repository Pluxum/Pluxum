// Server-only: the bounty plugin's own managed database.
// Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { index, integer, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

export const bountySchema = pluginSchema('bounty')

/** Member points balance for bounties and rewards. */
export const pointAccounts = bountySchema.table('point_accounts', {
	userId: uuid('user_id').primaryKey(),
	balance: integer('balance').notNull().default(100),
	earnedTotal: integer('earned_total').notNull().default(0),
	spentTotal: integer('spent_total').notNull().default(0),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

/** Audit trail of point credits and debits. */
export const pointLedger = bountySchema.table(
	'point_ledger',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		userId: uuid('user_id').notNull(),
		delta: integer('delta').notNull(),
		reason: text('reason').notNull(),
		refId: text('ref_id'),
		/** Who caused the entry; with `reason` and `refId` it may count only once. */
		actorId: uuid('actor_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('point_ledger_user_idx').on(table.userId, table.createdAt),
		uniqueIndex('point_ledger_once_idx').on(table.reason, table.refId, table.actorId),
	],
)

/** Active and settled thread bounties. */
export const bounties = bountySchema.table(
	'bounties',
	{
		threadId: uuid('thread_id').primaryKey(),
		sponsorId: uuid('sponsor_id').notNull(),
		amount: integer('amount').notNull(),
		status: text('status').notNull().default('open'),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		winnerUserId: uuid('winner_user_id'),
		winnerPostId: uuid('winner_post_id'),
		settledAt: timestamp('settled_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('bounties_status_exp_idx').on(table.status, table.expiresAt)],
)

export const bountyTables = { pointAccounts, pointLedger, bounties }
export type BountyTables = typeof bountyTables

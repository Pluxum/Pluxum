// Server-only: the accounts plugin's own managed database. Rows refer to Pluxum Core's users by
// their stable IDs only; there are no foreign keys across plugins.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pluginSchema } from '@pluxum/sdk'
import { index, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const accountsSchema = pluginSchema('accounts')
const devMigrationsDir = resolve(import.meta.dirname, '../../../migrations/auth')
const distMigrationsDir = resolve(import.meta.dirname, '../migrations/auth')
export const ACCOUNTS_MIGRATIONS_DIR = existsSync(distMigrationsDir)
	? distMigrationsDir
	: devMigrationsDir

/**
 * One email-and-password login per forum user. `id` names the account in the user's subject
 * (`local:<id>`), so the forum account exists before any login method knows its user ID.
 */
export const accounts = accountsSchema.table('accounts', {
	id: uuid('id').primaryKey(),
	userId: uuid('user_id').notNull().unique(),
	/** As typed with the domain lower-cased; matched case-insensitively through `emailKey`. */
	email: text('email').notNull(),
	/** `email` lower-cased: one account per address, whatever its case. */
	emailKey: text('email_key').notNull().unique(),
	/** `scrypt$N$r$p$salt$hash`, base64url parts. */
	passwordHash: text('password_hash').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	passwordChangedAt: timestamp('password_changed_at', { withTimezone: true })
		.defaultNow()
		.notNull(),
	/** When `email` was confirmed through a mailed link; null until then. */
	emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
})

/** Outstanding password resets; only the SHA-256 of the token is kept. */
export const passwordResets = accountsSchema.table(
	'password_resets',
	{
		tokenHash: text('token_hash').primaryKey(),
		accountId: uuid('account_id').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('password_resets_account_idx').on(table.accountId)],
)

/** Outstanding email confirmations; a link only confirms the address it was sent to. */
export const emailVerifications = accountsSchema.table(
	'email_verifications',
	{
		tokenHash: text('token_hash').primaryKey(),
		accountId: uuid('account_id').notNull(),
		emailKey: text('email_key').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index('email_verifications_account_idx').on(table.accountId)],
)

export const accountsTables = { accounts, passwordResets, emailVerifications }
export type AccountsTables = typeof accountsTables

// Server-only. Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
// Rows refer to forum core users by their stable IDs only; no foreign keys across plugins.
import { pluginSchema } from '@pluxum/sdk'
import { boolean, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { MailLocale } from './templates.ts'

export const mailSchema = pluginSchema('mail') // PostgreSQL schema `plugin_mail`

/**
 * Per-account notification mail preferences. No row means mail is on in the site default language.
 * The address is not kept here; it comes from the identity provider (core's contact email).
 */
export const mailPreferences = mailSchema.table('mail_preferences', {
	userId: uuid('user_id').primaryKey(),
	enabled: boolean('enabled').notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	locale: text('locale').$type<MailLocale>(),
})

export const mailTables = { mailPreferences }
export type MailTables = typeof mailTables

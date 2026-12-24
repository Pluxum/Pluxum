import { pluginSchema } from '@pluxum/sdk'
import type { PluginInstallReview } from '@pluxum/runtime'
import { sql } from 'drizzle-orm'
import {
	bigint,
	boolean,
	index,
	integer,
	jsonb,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from 'drizzle-orm/pg-core'

import type { Finding } from './contract.ts'
import type { AdvisoryLevel, PackageStatus, VersionStatus } from './shared.ts'

const schema = pluginSchema('market')
const moment = (name: string) => timestamp(name, { withTimezone: true })

/** An npm package its author listed. */
export const packages = schema.table(
	'packages',
	{
		name: text('name').primaryKey(),
		pluginId: text('plugin_id').notNull(),
		/** True while this package holds the pluginId claim (active with at least one listed version). */
		claimed: boolean('claimed').notNull().default(false),
		status: text('status').$type<PackageStatus>().notNull().default('active'),
		/** Where it is built. The numbers identify the repository; its name can change hands. */
		repositoryUrl: text('repository_url').notNull(),
		repositoryId: text('repository_id').notNull(),
		ownerId: text('owner_id').notNull(),
		registeredAt: moment('registered_at').notNull().defaultNow(),
		/** Versions published before this were never asked to be listed. */
		watchFrom: moment('watch_from').notNull(),
		etag: text('etag'),
		polledAt: moment('polled_at'),
		pollError: text('poll_error'),
	},
	(table) => [
		uniqueIndex('packages_plugin_id_idx')
			.on(table.pluginId)
			.where(sql`${table.claimed} = true`),
		index('packages_polled_at_idx').on(table.polledAt),
	],
)

/** One published version and what the checks found. */
export const versions = schema.table(
	'versions',
	{
		package: text('package').notNull(),
		version: text('version').notNull(),
		status: text('status').$type<VersionStatus>().notNull(),
		/** Empty for a version that could not be read. */
		integrity: text('integrity').notNull(),
		publisher: text('publisher'),
		publishedAt: moment('published_at'),
		repositoryUrl: text('repository_url'),
		repositoryId: text('repository_id'),
		ownerId: text('owner_id'),
		title: jsonb('title').$type<Record<string, string>>().notNull().default({}),
		description: text('description').notNull().default(''),
		category: text('category'),
		engine: text('engine'),
		capabilities: jsonb('capabilities')
			.$type<NonNullable<PluginInstallReview['capabilities']>>()
			.notNull()
			.default({}),
		hasBrowserCode: boolean('has_browser_code').notNull().default(false),
		totalBytes: integer('total_bytes').notNull().default(0),
		deprecated: text('deprecated'),
		findings: jsonb('findings').$type<Finding[]>().notNull().default([]),
		/** OSV entries a reviewer looked at and accepted. */
		acceptedVulns: jsonb('accepted_vulns').$type<string[]>().notNull().default([]),
		/** A person approved exactly this tarball. */
		reviewed: boolean('reviewed').notNull().default(false),
		reviewedBy: uuid('reviewed_by'),
		reviewedAt: moment('reviewed_at'),
		reviewNote: text('review_note'),
		checkedAt: moment('checked_at').notNull().defaultNow(),
		vulnsCheckedAt: moment('vulns_checked_at').notNull().defaultNow(),
	},
	(table) => [
		primaryKey({ columns: [table.package, table.version] }),
		index('versions_status_idx').on(table.status),
	],
)

/** The README of a version that was read; one without a README has an empty row. */
export const readmes = schema.table(
	'readmes',
	{
		package: text('package').notNull(),
		version: text('version').notNull(),
		source: text('source').notNull(),
		directory: text('directory').notNull(),
	},
	(table) => [primaryKey({ columns: [table.package, table.version] })],
)

/** A recall. It may name a package that was never listed. */
export const advisories = schema.table(
	'advisories',
	{
		number: integer('number').primaryKey().generatedAlwaysAsIdentity(),
		package: text('package').notNull(),
		versions: text('versions').notNull(),
		level: text('level').$type<AdvisoryLevel>().notNull(),
		reason: jsonb('reason').$type<Record<string, string>>().notNull(),
		fixedIn: text('fixed_in'),
		replacement: text('replacement'),
		url: text('url'),
		/** The OSV entry behind an automatic recall, so that it is made only once. */
		source: text('source'),
		createdBy: uuid('created_by'),
		publishedAt: moment('published_at').notNull().defaultNow(),
		withdrawnAt: moment('withdrawn_at'),
		withdrawnBy: uuid('withdrawn_by'),
	},
	(table) => [
		uniqueIndex('advisories_source_idx').on(table.package, table.versions, table.source),
		index('advisories_package_idx').on(table.package),
	],
)

export const reports = schema.table(
	'reports',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		package: text('package').notNull(),
		reporterId: uuid('reporter_id').notNull(),
		reason: text('reason').notNull(),
		createdAt: moment('created_at').notNull().defaultNow(),
		resolvedAt: moment('resolved_at'),
		resolvedBy: uuid('resolved_by'),
	},
	(table) => [index('reports_open_idx').on(table.resolvedAt, table.createdAt)],
)

/** The signed list as served; one row. */
export const safetyList = schema.table('safety_list', {
	id: integer('id').primaryKey(),
	sequence: bigint('sequence', { mode: 'number' }).notNull(),
	/** Hash of what was signed and with which key, to tell whether it has to be signed again. */
	contentHash: text('content_hash').notNull(),
	jws: text('jws').notNull(),
	issuedAt: moment('issued_at').notNull(),
})

export const tables = { packages, versions, readmes, advisories, reports, safetyList }

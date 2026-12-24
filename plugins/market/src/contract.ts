// What the market answers and its pages and other forums read.
import { z } from 'zod'

import {
	ADVISORY_LEVELS,
	FINDING_CODES,
	VERSION_STATUSES,
	type PackageStatus as ListingState,
} from './shared.ts'

const PACKAGE_STATUSES = ['active', 'withdrawn'] as const satisfies readonly ListingState[]

/** Why a version did not get listed by itself; `detail` is data (a host, an ID), not a sentence. */
export const Finding = z.object({ code: z.enum(FINDING_CODES), detail: z.string().optional() })
export type Finding = z.infer<typeof Finding>

const Text = z.record(z.string(), z.string())

export const Capabilities = z.object({
	database: z.boolean().optional(),
	secrets: z.boolean().optional(),
	storage: z.boolean().optional(),
	network: z.array(z.string()).readonly().optional(),
	slots: z.array(z.string()).readonly().optional(),
	pages: z.array(z.string()).readonly().optional(),
	permissions: z.array(z.string()).readonly().optional(),
	hooks: z.array(z.string()).readonly().optional(),
})
export type Capabilities = z.infer<typeof Capabilities>

export const Advisory = z.object({
	id: z.string(),
	package: z.string(),
	versions: z.string(),
	level: z.enum(ADVISORY_LEVELS),
	reason: Text,
	fixedIn: z.string().optional(),
	replacement: z.string().optional(),
	url: z.string().optional(),
	publishedAt: z.string(),
})
export type Advisory = z.infer<typeof Advisory>

/** A plugin as the catalogue lists it: its newest listed version. */
export const CatalogEntry = z.object({
	id: z.string(),
	package: z.string(),
	title: Text,
	description: z.string(),
	category: z.string().nullable(),
	version: z.string(),
	engine: z.string().nullable(),
	publishedAt: z.string().nullable(),
	repositoryUrl: z.string(),
	/** A person looked at this version. */
	reviewed: z.boolean(),
	deprecated: z.string().nullable(),
	/** Worst recall of this version. */
	advisory: z.enum(ADVISORY_LEVELS).nullable(),
})
export type CatalogEntry = z.infer<typeof CatalogEntry>

export const Catalog = z.object({
	items: z.array(CatalogEntry),
	total: z.number().int(),
	pageSize: z.number().int(),
	/** Versions and reports that wait for a reviewer; only a reviewer is told. */
	waiting: z.number().int().optional(),
})
export type Catalog = z.infer<typeof Catalog>

export const PluginDetail = CatalogEntry.extend({
	publisher: z.string().nullable(),
	capabilities: Capabilities,
	hasBrowserCode: z.boolean(),
	totalBytes: z.number(),
	versions: z.array(
		z.object({
			version: z.string(),
			publishedAt: z.string().nullable(),
			reviewed: z.boolean(),
			advisory: z.enum(ADVISORY_LEVELS).nullable(),
		}),
	),
	/** Recalls of any version, those of the version on show first. */
	advisories: z.array(Advisory.extend({ affectsCurrent: z.boolean() })),
})
export type PluginDetail = z.infer<typeof PluginDetail>

/** The README of the version on show. Its own answer: other forums read the detail, not this. */
export const PluginReadme = z.object({
	/** Safe HTML; `null` without a README. */
	html: z.string().nullable(),
	/** It was too long to show in full. */
	truncated: z.boolean(),
})
export type PluginReadme = z.infer<typeof PluginReadme>

export const HeldVersion = z.object({
	package: z.string(),
	id: z.string(),
	version: z.string(),
	/** The listed version it is compared with. */
	previous: z.string().nullable(),
	title: Text,
	description: z.string(),
	publisher: z.string().nullable(),
	publishedAt: z.string().nullable(),
	repositoryUrl: z.string().nullable(),
	engine: z.string().nullable(),
	capabilities: Capabilities,
	hasBrowserCode: z.boolean(),
	totalBytes: z.number(),
	findings: z.array(Finding),
})
export type HeldVersion = z.infer<typeof HeldVersion>

export const DecidedVersion = z.object({
	package: z.string(),
	id: z.string(),
	version: z.string(),
	title: Text,
	status: z.enum(['listed', 'rejected']),
	note: z.string().nullable(),
	decidedAt: z.string(),
})
export type DecidedVersion = z.infer<typeof DecidedVersion>

export const ReviewDesk = z.object({
	held: z.array(HeldVersion),
	reports: z.array(
		z.object({
			id: z.string(),
			package: z.string(),
			/** `null` while the catalogue does not show the plugin. */
			listed: z.object({ id: z.string(), version: z.string() }).nullable(),
			reason: z.string(),
			createdAt: z.string(),
		}),
	),
	/** What reviewers decided last, newest first; each can still be turned around. */
	decided: z.array(DecidedVersion),
	advisories: z.array(Advisory),
	failing: z.array(z.object({ package: z.string(), error: z.string() })),
	/** `null` while there is no key to sign with. */
	safetyList: z
		.object({
			sequence: z.number(),
			issuedAt: z.string(),
			/** `<key id>:<public key>`, as PLUXUM_SAFETY_LIST_KEYS takes it. */
			key: z.string(),
			url: z.string(),
		})
		.nullable(),
})
export type ReviewDesk = z.infer<typeof ReviewDesk>

/** What an author needs to know to list a package. */
export const ListingInfo = z.object({ origin: z.string().nullable() })
export type ListingInfo = z.infer<typeof ListingInfo>

export const LookupPackage = z.object({
	package: z.string(),
	id: z.string(),
	status: z.enum(PACKAGE_STATUSES),
	versions: z.array(
		z.object({
			version: z.string(),
			status: z.enum(VERSION_STATUSES),
			reviewed: z.boolean(),
			publishedAt: z.string().nullable(),
		}),
	),
})
export type LookupPackage = z.infer<typeof LookupPackage>

/** Where a package stands, for anyone who asks; its author checks on a listing with it. */
export const PackageStatus = z.object({
	package: z.string(),
	id: z.string(),
	status: z.enum(PACKAGE_STATUSES),
	versions: z.array(
		z.object({
			version: z.string(),
			status: z.enum(VERSION_STATUSES),
			reviewed: z.boolean(),
			/** Why a reviewer turned it down; `null` for any other status. */
			note: z.string().nullable(),
			publishedAt: z.string().nullable(),
		}),
	),
})
export type PackageStatus = z.infer<typeof PackageStatus>

export const RecallPreview = z.object({
	package: z.string(),
	exists: z.boolean(),
	matchingVersions: z.array(z.string()),
})
export type RecallPreview = z.infer<typeof RecallPreview>

export const Registered = z.object({
	package: z.string(),
	id: z.string(),
	version: z.string(),
	status: z.enum(VERSION_STATUSES),
	findings: z.array(Finding),
	/** Why a reviewer turned it down. */
	note: z.string().optional(),
})
export type Registered = z.infer<typeof Registered>

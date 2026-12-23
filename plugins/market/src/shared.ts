// Shared by the server and the pages. No zod here: the pages would ship it to every visitor.
export const EXT_ID = 'forum-market'
export const REVIEW_NODE = 'market.review'
export const PAGE_SIZE = 20
export const REPORT_MAX = 1000
export const REASON_MAX = 2000

export const ADVISORY_LEVELS = ['abandoned', 'vulnerable', 'blocked', 'malicious'] as const
export type AdvisoryLevel = (typeof ADVISORY_LEVELS)[number]

/** `withdrawn`: the author took it off the market. */
export type PackageStatus = 'active' | 'withdrawn'

/**
 * `held` waits for a reviewer, `refused` failed a check nobody can wave through, `rejected` was
 * turned down by a reviewer, `gone` was removed from npm.
 */
export const VERSION_STATUSES = ['listed', 'held', 'refused', 'rejected', 'gone'] as const
export type VersionStatus = (typeof VERSION_STATUSES)[number]

export const FINDING_CODES = [
	// These refuse a version.
	'invalid-package',
	'no-provenance',
	'plugin-id-changed',
	'has-links',
	// These hold it.
	'first-release',
	'repository-changed',
	'publisher-changed',
	'new-network',
	'new-capability',
	'new-browser-code',
	'destructive-sql',
	'vulnerability',
] as const
export type FindingCode = (typeof FINDING_CODES)[number]

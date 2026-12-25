// The market's plugins as /admin shows them on a site that installs from one.
import type { MetaDto } from '@pluxum/domain'

import { isExtensionRunning } from './extensions'
import type { PluginReviewCapabilities } from './plugin-install'
import type { PluginAdvisory, PluginAdvisoryLevel } from './plugin-safety'

/** Whether this site runs a market of its own, open to everyone at `/market`. */
export const hasMarket = (meta: MetaDto | null | undefined): boolean =>
	isExtensionRunning(meta, 'forum-market')

/** The market's public pages; the review desk belongs to /admin. */
export const isMarketPath = (pathname: string | undefined): boolean =>
	pathname === '/market' || pathname?.startsWith('/market/') === true

export interface MarketEntry {
	readonly id: string
	readonly package: string
	readonly title: Readonly<Record<string, string>>
	readonly description: string
	readonly version: string
	readonly engine: string | null
	readonly publishedAt: string | null
	readonly reviewed: boolean
	readonly deprecated: string | null
	readonly advisory: string | null
	/** Works with this Pluxum. */
	readonly compatible: boolean
	readonly installedVersion: string | null
	/** What is installed is older than `version`. */
	readonly upgrade: boolean
}

export interface MarketPage {
	readonly items: readonly MarketEntry[]
	readonly total: number
	readonly pageSize: number
}

export interface MarketPlugin extends MarketEntry {
	readonly repositoryUrl: string | null
	readonly publisher: string | null
	readonly capabilities: PluginReviewCapabilities
	readonly hasBrowserCode: boolean
	readonly totalBytes: number
	readonly versions: ReadonlyArray<{
		readonly version: string
		readonly publishedAt: string | null
		readonly reviewed: boolean
		readonly advisory: PluginAdvisoryLevel | (string & {}) | null
	}>
	readonly advisories: ReadonlyArray<
		PluginAdvisory & {
			/** It is about `version`, not only about others. */
			readonly affectsCurrent: boolean
		}
	>
	readonly readme?: Readonly<{
		readonly html: string | null
		readonly truncated: boolean
	}> | null
}

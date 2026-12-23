// What the parts of the market share: the plugin's own context and the servers it talks to.
import type { NpmRegistryClient, SigstoreVerify } from '@pluxum/runtime'
import type { PluginContext, PluginHttp } from '@pluxum/sdk'
import type { JWTVerifyGetKey } from 'jose'

import type { packages, tables, versions } from './database.ts'

export const DAY_MS = 24 * 60 * 60 * 1000
export const HOUR_MS = 60 * 60 * 1000

export type PackageRow = typeof packages.$inferSelect
export type VersionRow = typeof versions.$inferSelect

/** What the plugin talks to outside this process; tests put their own servers here. */
export interface MarketRemotes {
	readonly fetch: PluginHttp['fetch']
	readonly registryUrl: string
	readonly registry: NpmRegistryClient
	readonly verify: SigstoreVerify
	readonly githubKeys: JWTVerifyGetKey
}

export interface MarketContext extends Pick<
	PluginContext<unknown, typeof tables>,
	'db' | 'log' | 'rates' | 'secrets'
> {
	readonly remotes: MarketRemotes
	readonly now: () => number
	/** Public address of this site; `null` while none is set. */
	readonly origin: () => string | null
	/** To be called after every change to what is listed or recalled. */
	readonly changed: () => Promise<void>
}

export const iso = (date: Date | null): string | null => date?.toISOString() ?? null
export const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error)

// Address of the static plugin registry admins browse in `/admin/market`.
// Defaults to the official Pluxum registry; set `PLUXUM_MARKET_URL` to override or `none`/`off` to disable.
import { readMarketPlugin, searchMarket } from '@pluxum/runtime'
import { data } from 'react-router'

export { readMarketPlugin, searchMarket }

export const DEFAULT_MARKET_URL = 'https://registry.pluxum.dev'

const DISABLED_VALUES = new Set(['none', 'off', 'false', '0'])

/** Address of the plugin registry this site's admins install from, or `undefined` when disabled. */
export function clientMarketUrl(): string | undefined {
	const raw = process.env.PLUXUM_MARKET_URL?.trim() ?? ''
	if (raw === '') return DEFAULT_MARKET_URL
	if (DISABLED_VALUES.has(raw.toLowerCase())) return undefined
	return raw
}

/** Whether `/admin/market` is enabled on this site. */
export function hasClientMarket(): boolean {
	return clientMarketUrl() !== undefined
}

/** Whether the public read-only `/market` directory is shown to all visitors. */
export function publicMarketEnabled(): boolean {
	return process.env.PLUXUM_PUBLIC_MARKET?.trim() === 'true' && clientMarketUrl() !== undefined
}

/** The same for a page that is only there with a registry to install from. */
export function requireClientMarket(): string {
	const url = clientMarketUrl()
	if (url === undefined) throw data(null, { status: 404 })
	return url
}

/** Returns the registry address for the public `/market` routes, or throws 404 when disabled. */
export function requirePublicMarket(): string {
	if (!publicMarketEnabled()) throw data(null, { status: 404 })
	return requireClientMarket()
}

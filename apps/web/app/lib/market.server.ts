// The plugin market comes in two editions, chosen by the environment:
//
// - `official`: this site runs the market. Everyone browses it at /market and copies package
//   names, reviewers work at /admin/market/review, and nothing installs from it here.
// - `client`: admins browse another site's market at /admin/market and install from it.
import { data } from 'react-router'

export type MarketEdition = 'official' | 'client'

const setting = (name: string) => process.env[name]?.trim() ?? ''

/** Running the market wins over pointing at one: its site installs no plugins of others. */
export function marketEdition(): MarketEdition | null {
	if (setting('PLUXUM_MARKET_SERVER') === 'true') return 'official'
	return setting('PLUXUM_MARKET_URL') === '' ? null : 'client'
}

/** Address of the market this site's admins install from. */
export function clientMarketUrl(): string | undefined {
	return marketEdition() === 'client' ? setting('PLUXUM_MARKET_URL') : undefined
}

/** The same for a page that is only there with a market to install from. */
export function requireClientMarket(): string {
	const url = clientMarketUrl()
	if (url === undefined) throw data(null, { status: 404 })
	return url
}

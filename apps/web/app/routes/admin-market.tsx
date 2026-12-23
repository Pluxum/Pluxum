import { redirect } from 'react-router'

import { MarketBrowser } from '../components/admin/market-browser'
import { marketEdition, requireClientMarket } from '../lib/market.server'

/** The plugin market on a site that installs from it; the official site reviews here instead. */
export function loader() {
	if (marketEdition() === 'official') throw redirect('/admin/market/review')
	requireClientMarket()
	return null
}

export default function AdminMarketRoute() {
	return <MarketBrowser />
}

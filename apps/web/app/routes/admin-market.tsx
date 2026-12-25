import { MarketBrowser } from '../components/admin/market-browser'
import { requireClientMarket } from '../lib/market.server'

/** The plugin market in `/admin/market`. */
export function loader() {
	requireClientMarket()
	return null
}

export default function AdminMarketRoute() {
	return <MarketBrowser />
}

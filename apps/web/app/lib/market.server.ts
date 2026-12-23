// Which plugin market this forum's admins browse: the one it is pointed at, or the one it runs.

const setting = (name: string) => process.env[name]?.trim() ?? ''

export const runsMarket = (): boolean => setting('PLUXUM_MARKET_SERVER') === 'true'

/** Where the market's pages are for a browser: an origin, '' for this very site, null for none. */
export function marketPagesOrigin(): string | null {
	const url = setting('PLUXUM_MARKET_URL')
	if (url !== '') return url
	return runsMarket() ? '' : null
}

/** Where the server reads the catalogue. Its own market it asks over the address it listens on. */
export function marketApiOrigin(): string | undefined {
	const url = setting('PLUXUM_MARKET_URL')
	if (url !== '') return url
	if (!runsMarket()) return undefined
	const host = setting('HOST')
	const local = host === '' || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
	return `http://${local.includes(':') ? `[${local}]` : local}:${setting('PORT') || '3000'}`
}

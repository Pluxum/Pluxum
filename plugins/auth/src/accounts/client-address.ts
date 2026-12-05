import { BlockList, isIP } from 'node:net'

/**
 * Proxies whose `X-Forwarded-For` entries are not the client: loopback and private networks
 * (Traefik, web-public) and the CDNs Traefik trusts (`/root/infra/traefik/traefik.yml`, kept in
 * step with https://www.cloudflare.com/ips/ and https://api.fastly.com/public-ip-list).
 */
const TRUSTED = [
	'127.0.0.0/8',
	'10.0.0.0/8',
	'172.16.0.0/12',
	'192.168.0.0/16',
	'::1/128',
	'fc00::/7',
	// Cloudflare
	'173.245.48.0/20',
	'103.21.244.0/22',
	'103.22.200.0/22',
	'103.31.4.0/22',
	'141.101.64.0/18',
	'108.162.192.0/18',
	'190.93.240.0/20',
	'188.114.96.0/20',
	'197.234.240.0/22',
	'198.41.128.0/17',
	'162.158.0.0/15',
	'104.16.0.0/13',
	'104.24.0.0/14',
	'172.64.0.0/13',
	'131.0.72.0/22',
	'2400:cb00::/32',
	'2606:4700::/32',
	'2803:f800::/32',
	'2405:b500::/32',
	'2405:8100::/32',
	'2a06:98c0::/29',
	'2c0f:f248::/32',
	// Fastly
	'23.235.32.0/20',
	'43.249.72.0/22',
	'90.98.0.0/17',
	'90.98.128.0/18',
	'103.244.50.0/24',
	'103.245.222.0/23',
	'103.245.224.0/24',
	'104.156.80.0/20',
	'140.248.64.0/18',
	'140.248.128.0/17',
	'146.75.0.0/17',
	'151.101.0.0/16',
	'157.52.64.0/18',
	'167.82.0.0/17',
	'167.82.128.0/20',
	'167.82.160.0/20',
	'167.82.224.0/20',
	'172.111.64.0/18',
	'185.31.16.0/22',
	'199.27.72.0/21',
	'199.232.0.0/16',
	'2a04:4e40::/32',
	'2a04:4e42::/31',
	'2a04:4e44::/32',
] as const

const trusted = new BlockList()
for (const range of TRUSTED) {
	const [address = '', prefix = ''] = range.split('/')
	trusted.addSubnet(address, Number(prefix), isIP(address) === 6 ? 'ipv6' : 'ipv4')
}

/**
 * Who sent the request, for per-client limits: the right-most `X-Forwarded-For` hop that is not
 * one of our proxies. Entries left of it were written by the client and prove nothing.
 */
export function clientAddress(request: Request): string {
	const hops = (request.headers.get('x-forwarded-for') ?? '')
		.split(',')
		.map((hop) => hop.trim())
		.filter((hop) => hop !== '')
	for (const hop of hops.toReversed()) {
		const family = isIP(hop)
		if (family === 0) return 'unknown'
		if (!trusted.check(hop, family === 6 ? 'ipv6' : 'ipv4')) return hop
	}
	return hops[0] ?? 'unknown'
}

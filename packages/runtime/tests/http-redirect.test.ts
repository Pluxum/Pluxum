import { expect, it } from 'vitest'
import { redirectInit } from '../src/infra/http'

const origin = new URL('https://forum.example/start')

it('keeps credentials for same-origin redirects', () => {
	const init = { headers: { Authorization: 'test' } }
	expect(redirectInit(origin, new URL('/next', origin), init)).toBe(init)
})

it.each(['https://cdn.example', 'http://forum.example', 'https://forum.example:8443'])(
	'drops credentials permanently after redirecting to %s',
	(target) => {
		const headers = new Headers({
			Authorization: 'test',
			Cookie: 'sample=value',
			'Proxy-Authorization': 'test',
			Accept: 'application/json',
			'X-Api-Key': 'test',
		})
		const next = new URL(target)
		const outbound = redirectInit(origin, next, { headers, timeoutMs: 1000 })
		const back = redirectInit(next, origin, outbound)
		for (const init of [outbound, back]) {
			expect(Object.fromEntries(new Headers(init.headers))).toEqual({ accept: 'application/json' })
			expect(init.timeoutMs).toBe(1000)
		}
		expect(headers.get('authorization')).toBe('test')
	},
)

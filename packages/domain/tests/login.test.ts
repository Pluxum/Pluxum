import { describe, expect, it } from 'vitest'

import { loginHref, type MetaDto } from '@pluxum/domain'

const auth = (password: boolean): MetaDto['auth'] => ({
	loginAvailable: true,
	provider: true,
	providerLabel: null,
	password,
})

describe('loginHref', () => {
	it('goes to the sign-in page when passwords exist, else to the provider', () => {
		expect(loginHref(auth(true), '/notifications')).toBe('/login?returnTo=%2Fnotifications')
		expect(loginHref(auth(false), '/messages/a b')).toBe(
			'/api/forum/auth/login?returnTo=%2Fmessages%2Fa%20b',
		)
		expect(loginHref(null, '/')).toBe('/api/forum/auth/login?returnTo=%2F')
	})
})

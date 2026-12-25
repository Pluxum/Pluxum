import { RuntimeRedisManager, type RedisManagerLike } from '@pluxum/runtime'
import { createTestRuntime } from '@pluxum/runtime/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	CORE_MIGRATIONS_DIR,
	type ForumAuth,
	ForumAuthPlugin,
	ForumCorePlugin,
} from '../../src/index.ts'
import { sha256Hex } from '../../src/auth/crypto.ts'
import { CLIENT_ID, createMockIssuer, ISSUER, type MockUser } from './mock-issuer.ts'

const ORIGIN = 'https://forum.test'
const COOKIE = '__Host-forum_session'

const configured = (extra: Record<string, unknown> = {}) => ({
	publicOrigin: ORIGIN,
	oidc: { issuer: ISSUER, clientId: CLIENT_ID },
	...extra,
})

function throwRedisDown(): never {
	throw new Error('redis down')
}

function createBrokenRedis(): RedisManagerLike {
	return {
		available: true,
		connectionIds: () => ['session'],
		has: (id = 'session') => id === 'session',
		getClient: () => undefined,
		ping: async () => throwRedisDown(),
		evalScript: async () => throwRedisDown(),
		close: async () => {},
	}
}

async function startAuth(
	options: {
		redis?: RedisManagerLike
		config?: Record<string, unknown>
	} = {},
) {
	const harness = await createTestRuntime({ redis: options.redis })
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(ForumAuthPlugin, { config: options.config, rawRedisKeys: true })
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('The forum service is not active')
	const auth = harness.runtime.getService('auth')
	if (!auth) throw new Error('ForumAuthPlugin service is not active')
	expect(auth).not.toBeInstanceOf(ForumAuthPlugin)
	expect(auth).not.toHaveProperty('ctx')
	return { harness, core, auth, [Symbol.asyncDispose]: () => harness.close() }
}

/** Starts a sign-in as one browser: the provider's address, and what its callback request carries. */
async function startLogin(auth: ForumAuth, returnTo: string | null = '/') {
	const { url, setCookie } = (await auth.beginLogin(new Request(`${ORIGIN}/`), returnTo)).unwrap()
	const [cookie = ''] = setCookie.split(';')
	return {
		url,
		setCookie,
		finish: async (callback: string) => {
			const outcome = await auth.completeCallback(new Request(callback, { headers: { cookie } }))
			return outcome.map((value) => {
				if (value.kind !== 'login') throw new Error('expected a login')
				return value
			})
		},
	}
}

const withSession = (id: string) =>
	new Request(`${ORIGIN}/`, { headers: { cookie: `other=1; ${COOKIE}=${id}` } })

/** The session ID a `Set-Cookie` value hands to the browser. */
function sessionIdOf(setCookie: string): string {
	const [pair = ''] = setCookie.split(';')
	expect(pair.startsWith(`${COOKIE}=`)).toBe(true)
	return pair.slice(COOKIE.length + 1)
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('ForumAuthPlugin without a session store', () => {
	it('reports a session it cannot check as unavailable, and guests as guests', async () => {
		await using env = await startAuth({
			redis: createBrokenRedis(),
			config: configured(),
		})
		const { auth } = env

		expect(await auth.authenticate(new Request(`${ORIGIN}/`))).toEqual({ status: 'guest' })
		// A malformed cookie is not a session and never reaches Redis.
		expect(await auth.authenticate(withSession('short'))).toEqual({ status: 'guest' })
		expect(await auth.authenticate(withSession('a'.repeat(43)))).toEqual({
			status: 'unavailable',
		})
		const everywhere = await auth.logoutEverywhere(withSession('a'.repeat(43)))
		expect(everywhere.isErr() && everywhere.error.code).toBe('unavailable')
		// Logging out still clears the browser's cookie.
		expect((await auth.logout(withSession('a'.repeat(43)))).setCookie).toContain('Max-Age=0')

		const request = (origin: string) => new Request(`${ORIGIN}/`, { headers: { origin } })
		expect(auth.allowsOrigin(request(ORIGIN))).toBe(true)
		expect(auth.allowsOrigin(request('https://evil.test'))).toBe(false)
		expect(auth.allowsOrigin(new Request(`${ORIGIN}/`))).toBe(true)
	})

	it('keeps test login off without a token hash and refuses a wrong token', async () => {
		const hash = await sha256Hex('right-token')
		await using offEnv = await startAuth({
			redis: createBrokenRedis(),
			config: configured(),
		})
		const { auth: off } = offEnv
		expect(off.testLoginAvailable()).toBe(false)
		const disabled = await off.testLogin('right-token', { name: 'ada' }, null)
		expect(disabled.isErr() && disabled.error.code).toBe('unavailable')

		await using onEnv = await startAuth({
			redis: createBrokenRedis(),
			config: configured({ testLoginTokenSha256: hash }),
		})
		const { auth: on } = onEnv
		expect(on.testLoginAvailable()).toBe(true)
		const refused = await Promise.all(
			[null, 'wrong-token', ''].map((token) => on.testLogin(token, { name: 'ada' }, null)),
		)
		expect(refused.map((result) => result.isErr() && result.error.code)).toEqual([
			'rejected',
			'rejected',
			'rejected',
		])
		const badName = await on.testLogin('right-token', { name: 'Ada Lovelace' }, null)
		expect(badName.isErr() && badName.error.code).toBe('rejected')
	})

	it('refuses a plain HTTP public origin in production', async () => {
		const previous = process.env.NODE_ENV
		process.env.NODE_ENV = 'production'
		try {
			await using harness = await createTestRuntime({ redis: createBrokenRedis() })
			harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
			harness.register(ForumAuthPlugin, {
				rawRedisKeys: true,
				config: configured({ publicOrigin: 'http://forum.test' }),
			})
			await harness.runtime.startAll()
			const state = harness.runtime.getState('auth')
			expect(state?.status).toBe('failed')
			expect(state?.error?.message).toContain('https://')
		} finally {
			process.env.NODE_ENV = previous
		}
	})

	it('refuses clearing OIDC config when password login is unavailable', async () => {
		await using env = await startAuth({
			redis: createBrokenRedis(),
			config: configured({ adminSubjects: ['sub-admin'] }),
		})
		const { harness, auth } = env
		expect(auth.loginAvailable()).toBe(true)
		expect(auth.passwordLoginAvailable()).toBe(false)
		expect(auth.adminSubjects()).toEqual(['sub-admin'])

		await expect(harness.runtime.updateConfig('auth', { publicOrigin: ORIGIN })).rejects.toThrow(
			/OIDC|password/i,
		)
		expect(auth.loginAvailable()).toBe(true)
	})
})

function createMemoryRedis(): RedisManagerLike {
	const hashes = new Map<string, Map<string, string>>()
	const strings = new Map<string, string>()
	return {
		available: true,
		connectionIds: () => ['session'],
		has: (id = 'session') => id === 'session',
		getClient: () => undefined,
		ping: async () => 1,
		close: async () => {},
		evalScript: async (script, input) => {
			if (!script.decode) {
				throw new Error(`Script missing decode in memory redis: ${script.name}`)
			}
			const decode = script.decode
			switch (script.name) {
				case 'forum.session.create': {
					const [hashKey = ''] = input.keys
					const [, userId = '', sid = '', createdAt = '', expiresAt = '', , ua = ''] = input.args
					hashes.set(
						hashKey,
						new Map([
							['userId', userId],
							['sid', sid],
							['createdAt', createdAt],
							['seenAt', createdAt],
							['expiresAt', expiresAt],
							['ua', ua],
						]),
					)
					return decode(1)
				}
				case 'forum.session.touch': {
					const [hashKey = ''] = input.keys
					const [now = '0'] = input.args
					const entry = hashes.get(hashKey)
					if (!entry) return decode(null)
					if (Number(entry.get('expiresAt') ?? '0') - Number(now) <= 0) {
						hashes.delete(hashKey)
						return decode(null)
					}
					entry.set('seenAt', now)
					return decode(entry.get('userId') ?? null)
				}
				case 'forum.login-state.put': {
					const [key = ''] = input.keys
					const [value = ''] = input.args
					strings.set(key, value)
					return decode(1)
				}
				case 'forum.login-state.take': {
					const [key = ''] = input.keys
					const value = strings.get(key) ?? null
					strings.delete(key)
					return decode(value)
				}
				default:
					throw new Error(`Unexpected script in memory redis: ${script.name}`)
			}
		},
	}
}

describe('ForumAuthPlugin OIDC sudo re-authentication', () => {
	it('reports sudo methods accurately and completes OIDC prompt=login re-auth without replacing the session', async () => {
		const issuer = await createMockIssuer()
		vi.stubGlobal('fetch', issuer.fetch)
		const sub = subject()
		await using env = await startAuth({
			redis: createMemoryRedis(),
			config: configured({ adminSubjects: [sub] }),
		})
		const { auth, core } = env

		const loginStart = await startLogin(auth)
		const loginResult = (
			await loginStart.finish(issuer.authorize(loginStart.url, { sub, name: 'Ada' }))
		).unwrap()
		const sessionId = sessionIdOf(loginResult.setCookie)
		const authCheck = await auth.authenticate(withSession(sessionId))
		if (authCheck.status !== 'authenticated') throw new Error('expected authenticated session')
		const userId = authCheck.userId

		// OIDC user without local password reports ['oidc'].
		expect(await auth.sudoMethods(userId)).toEqual(['oidc'])
		const withdrawPresence = auth.registerPasswordPresence(async () => true)
		expect(await auth.sudoMethods(userId)).toEqual(['password', 'oidc'])
		withdrawPresence()
		expect(await auth.sudoMethods(userId)).toEqual(['oidc'])

		// Local user reports [] without password presence, ['password'] with it, never 'oidc'.
		const localUser = (
			await core.ensureUser({ subject: `local:${crypto.randomUUID()}`, displayName: 'Local' })
		).unwrap()
		expect(await auth.sudoMethods(localUser.id)).toEqual([])
		const localSession = sessionIdOf(await auth.openSession(localUser.id, 'vitest'))
		const localReauth = await auth.beginReauth(withSession(localSession), '/admin/plugins')
		expect(localReauth.isErr() && localReauth.error.code).toBe('rejected')

		const events: Array<{ ok: boolean; reason?: string; method: string; userId: string }> = []
		auth.registerReauthHandler((event) => {
			events.push({
				ok: event.ok,
				reason: event.ok ? undefined : event.reason,
				method: event.method,
				userId: event.userId,
			})
			return { ok: true }
		})

		// Successful re-auth sends prompt=login & max_age=0 and keeps existing cookie intact.
		const reauthUrl = (
			await auth.beginReauth(withSession(sessionId), '/admin/plugins?status=running')
		).unwrap()
		const parsedReauth = new URL(reauthUrl)
		expect(parsedReauth.searchParams.get('prompt')).toBe('login')
		expect(parsedReauth.searchParams.get('max_age')).toBe('0')
		expect(parsedReauth.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/forum/auth/callback`)

		const reauthCallback = issuer.authorize(reauthUrl, { sub, name: 'Ada' })
		const completed = (
			await auth.completeCallback(
				new Request(reauthCallback, { headers: { cookie: `${COOKIE}=${sessionId}` } }),
			)
		).unwrap()
		expect(completed).toEqual({
			kind: 'reauth',
			returnTo: '/admin/plugins?status=running&sudo=ok',
		})
		expect(events).toEqual([{ ok: true, reason: undefined, method: 'oidc', userId }])

		// Returning to a plugin install review page preserves review, name, version and market params.
		const reviewPath =
			'/admin/plugins/install?review=rev-1&name=%40acme%2Fgreeter&version=1.1.0&market=greeter'
		const reviewReauthUrl = (await auth.beginReauth(withSession(sessionId), reviewPath)).unwrap()
		const reviewCallback = issuer.authorize(reviewReauthUrl, { sub, name: 'Ada' })
		const reviewCompleted = (
			await auth.completeCallback(
				new Request(reviewCallback, { headers: { cookie: `${COOKIE}=${sessionId}` } }),
			)
		).unwrap()
		expect(reviewCompleted).toEqual({
			kind: 'reauth',
			returnTo: `${reviewPath}&sudo=ok`,
		})

		// Replaying a reauth state fails.
		const replay = await auth.completeCallback(
			new Request(reauthCallback, { headers: { cookie: `${COOKIE}=${sessionId}` } }),
		)
		expect(replay.isErr()).toBe(true)

		// Wrong subject at IdP fails with mismatch and does not grant sudo.
		const mismatchUrl = (await auth.beginReauth(withSession(sessionId), '/admin/plugins')).unwrap()
		const mismatchCb = issuer.authorize(mismatchUrl, { sub: subject(), name: 'Other' })
		const mismatch = await auth.completeCallback(
			new Request(mismatchCb, { headers: { cookie: `${COOKIE}=${sessionId}` } }),
		)
		expect(mismatch.isErr() && mismatch.error.returnTo).toBe('/admin/plugins?sudo=mismatch')

		// Missing or stale auth_time fails closed with stale.
		issuer.options.authTime = null
		const noAuthTimeUrl = (
			await auth.beginReauth(withSession(sessionId), '/admin/plugins')
		).unwrap()
		const noAuthTimeCb = issuer.authorize(noAuthTimeUrl, { sub, name: 'Ada' })
		const noAuthTime = await auth.completeCallback(
			new Request(noAuthTimeCb, { headers: { cookie: `${COOKIE}=${sessionId}` } }),
		)
		expect(noAuthTime.isErr() && noAuthTime.error.returnTo).toBe('/admin/plugins?sudo=stale')

		issuer.options.authTime = Math.floor(Date.now() / 1000) - 300
		const staleUrl = (await auth.beginReauth(withSession(sessionId), '/admin/plugins')).unwrap()
		const staleCb = issuer.authorize(staleUrl, { sub, name: 'Ada' })
		const stale = await auth.completeCallback(
			new Request(staleCb, { headers: { cookie: `${COOKIE}=${sessionId}` } }),
		)
		expect(stale.isErr() && stale.error.returnTo).toBe('/admin/plugins?sudo=stale')
		issuer.options.authTime = undefined

		// Different browser session cannot redeem another session's reauth callback.
		const otherSession = sessionIdOf(await auth.openSession(userId, 'other-browser'))
		const sessionUrl = (await auth.beginReauth(withSession(sessionId), '/admin/plugins')).unwrap()
		const sessionCb = issuer.authorize(sessionUrl, { sub, name: 'Ada' })
		const wrongSession = await auth.completeCallback(
			new Request(sessionCb, { headers: { cookie: `${COOKIE}=${otherSession}` } }),
		)
		expect(wrongSession.isErr() && wrongSession.error.returnTo).toBe('/admin/plugins?sudo=expired')

		// Provider cancellation redirects back to returnTo with sudo=canceled.
		const cancelUrl = (await auth.beginReauth(withSession(sessionId), '/admin/plugins')).unwrap()
		const cancelState = new URL(cancelUrl).searchParams.get('state')
		const canceled = await auth.completeCallback(
			new Request(`${ORIGIN}/api/forum/auth/callback?error=access_denied&state=${cancelState}`, {
				headers: { cookie: `${COOKIE}=${sessionId}` },
			}),
		)
		expect(canceled.isErr() && canceled.error.returnTo).toBe('/admin/plugins?sudo=canceled')

		expect(events.map((e) => (e.ok ? 'ok' : e.reason))).toEqual([
			'ok',
			'ok',
			'mismatch',
			'stale',
			'stale',
			'expired',
			'canceled',
		])
	})
})

describe('ForumAuthPlugin sign-in attempts', () => {
	it('only completes in the browser that started it', async () => {
		const issuer = await createMockIssuer()
		vi.stubGlobal('fetch', issuer.fetch)
		await using env = await startAuth({ redis: createMemoryRedis(), config: configured() })
		const { auth, core } = env
		const attempt = await startLogin(auth)
		expect(attempt.setCookie).toMatch(
			/^__Host-forum_login=[\w-]{43}; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax; Secure$/,
		)

		// Someone else's callback address, opened by a browser that never asked to sign in.
		const planted = issuer.authorize(attempt.url, { sub: subject(), name: 'Mallory' })
		const refused = await auth.completeCallback(new Request(planted))
		expect(refused.isErr() && refused.error.code).toBe('rejected')
		// The browser's own attempt in another tab does not vouch for it either.
		const other = await startLogin(auth)
		const second = await startLogin(auth)
		const mixed = await other.finish(issuer.authorize(second.url, { sub: subject() }))
		expect(mixed.isErr() && mixed.error.code).toBe('rejected')

		// Two attempts of one browser share the cookie, so both complete.
		const [cookie = ''] = other.setCookie.split(';')
		const again = (
			await auth.beginLogin(new Request(`${ORIGIN}/`, { headers: { cookie } }), '/')
		).unwrap()
		expect(again.setCookie).toBe(other.setCookie)

		// A name the forum would refuse does not keep its owner out.
		const sub = subject()
		const named = await startLogin(auth)
		;(await named.finish(issuer.authorize(named.url, { sub, name: '\u200B\u202E' }))).unwrap()
		expect((await core.findUserBySubject(sub))?.displayName).toBe('新用户')
	})
})

// Live checks against the dev valkey; set FORUM_TEST_REDIS_URL to enable. They use database 13:
// 0–2 of the same Valkey belong to the running forum, 13–15 are for live tests.
const liveUrl = process.env.FORUM_TEST_REDIS_URL

async function startLive(config: Record<string, unknown> = {}) {
	const issuer = await createMockIssuer()
	vi.stubGlobal('fetch', issuer.fetch)
	const redis = new RuntimeRedisManager([{ id: 'session', url: liveUrl ?? '', database: 13 }])
	await redis.connect()
	const { harness, core, auth } = await startAuth({
		redis,
		config: configured({
			session: { idleTtlSeconds: 300, absoluteTtlSeconds: 300 },
			...config,
		}),
	})
	const login = async (user: MockUser, returnTo: string | null = '/') => {
		const started = await startLogin(auth, returnTo)
		const callback = issuer.authorize(started.url, user)
		return { again: () => started.finish(callback), result: await started.finish(callback) }
	}
	/** Logs in and returns the session ID; the login must succeed. */
	const session = async (user: MockUser) => {
		const { result } = await login(user)
		if (result.isErr()) throw new Error(result.error.message)
		return sessionIdOf(result.value.setCookie)
	}
	return {
		harness,
		redis,
		auth,
		issuer,
		login,
		session,
		core,
		[Symbol.asyncDispose]: async () => {
			await harness.close()
			await redis.close()
		},
	}
}

// Subjects are unique per run so that repeated runs do not see each other's sessions.
const subject = () => `sub-${crypto.randomUUID()}`

describe.skipIf(!liveUrl)('ForumAuthPlugin with Redis sessions', () => {
	it('logs a user in through the provider and resolves the session afterwards', async () => {
		const sub = subject()
		await using env = await startLive({ adminSubjects: [sub] })
		const { auth, core, login } = env
		expect(auth.loginAvailable()).toBe(true)

		const authorization = new URL((await startLogin(auth, '/t/42?page=2')).url)
		expect(authorization.origin + authorization.pathname).toBe(`${ISSUER}/authorize`)
		expect(authorization.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/forum/auth/callback`)
		expect(authorization.searchParams.get('scope')).toBe('openid profile email')

		const { again, result } = await login({ sub, name: '  Ada   Lovelace ' }, '/t/42?page=2')
		const completed = result.unwrap()
		expect(completed.returnTo).toBe('/t/42?page=2')
		expect(completed.setCookie).toMatch(/; Max-Age=300; Path=\/; HttpOnly; SameSite=Lax; Secure$/)

		const id = sessionIdOf(completed.setCookie)
		const authentication = await auth.authenticate(withSession(id))
		if (authentication.status !== 'authenticated') throw new Error('expected a session')
		expect((await core.getUser(authentication.userId)).unwrap().displayName).toBe('Ada Lovelace')
		// The configured subject became an admin at login.
		expect((await core.principalOf(authentication.userId)).roles).toEqual(['member', 'admin'])

		// A callback URL works once: replaying it does not open a second session.
		const replay = await again()
		expect(replay.isErr() && replay.error.code).toBe('rejected')

		expect((await auth.logout(withSession(id))).setCookie).toMatch(
			new RegExp(`^${COOKIE}=; Max-Age=0; `),
		)
		expect(await auth.authenticate(withSession(id))).toEqual({ status: 'guest' })
	})

	it('opens sessions for other login methods and tracks password login', async () => {
		await using env = await startLive()
		const { auth, core } = env
		expect(auth.publicOrigin()).toBe(ORIGIN)
		const user = (
			await core.ensureUser({ subject: `local:${subject()}`, displayName: 'Ada' })
		).unwrap()
		const setCookie = await auth.openSession(user.id, 'vitest')
		expect(await auth.authenticate(withSession(sessionIdOf(setCookie)))).toEqual({
			status: 'authenticated',
			userId: user.id,
		})
		expect(auth.providerLabel()).toBeNull()
		expect(auth.passwordLoginAvailable()).toBe(false)
		const withdraw = auth.registerPasswordLogin()
		expect(auth.passwordLoginAvailable()).toBe(true)
		withdraw()
		expect(auth.passwordLoginAvailable()).toBe(false)
	})

	it('keeps the address the provider vouches for, from the ID token or UserInfo', async () => {
		await using env = await startLive()
		const { auth, core, issuer, login } = env
		const sub = subject()
		const emailAfterLogin = async (user: MockUser) => {
			const id = sessionIdOf((await login(user)).result.unwrap().setCookie)
			const authentication = await auth.authenticate(withSession(id))
			if (authentication.status !== 'authenticated') throw new Error('expected a session')
			return core.contactEmail(authentication.userId)
		}

		expect(await emailAfterLogin({ sub })).toBeNull()
		expect(await emailAfterLogin({ sub, email: 'ada@example.com', emailVerified: true })).toBe(
			'ada@example.com',
		)
		// An address the provider has not verified is not used, and replaces the old one.
		expect(
			await emailAfterLogin({ sub, email: 'other@example.com', emailVerified: false }),
		).toBeNull()
		// Providers that never verify leave the claim out; UserInfo is asked when the token lacks it.
		issuer.options.nameInIdToken = false
		expect(await emailAfterLogin({ sub, name: 'Ada', email: 'ada@example.org' })).toBe(
			'ada@example.org',
		)
	})

	it('rejects login attempts that do not check out', async () => {
		await using env = await startLive()
		const { auth, issuer, login } = env

		// A return target that would leave the forum falls back to the home page.
		const escapes = ['//evil.test/', '/\\evil.test', 'https://evil.test/', '/a b', null]
		const landed = await Promise.all(
			escapes.map(async (target) => (await login({ sub: subject() }, target)).result),
		)
		expect(landed.map((result) => result.unwrap().returnTo)).toEqual(escapes.map(() => '/'))

		const unknownState = await auth.completeCallback(
			new Request(`${ORIGIN}/api/forum/auth/callback?code=x&state=never-issued`),
		)
		expect(unknownState.isErr() && unknownState.error.code).toBe('rejected')

		// The provider reports a refusal by redirecting back without a code.
		const started = await startLogin(auth)
		const state = new URL(started.url).searchParams.get('state')
		const denied = await started.finish(
			`${ORIGIN}/api/forum/auth/callback?error=access_denied&state=${state}`,
		)
		expect(denied.isErr() && denied.error.code).toBe('rejected')

		// An ID token minted for another login attempt (wrong nonce) is not accepted.
		issuer.options.tamperNonce = true
		const { result } = await login({ sub: subject() })
		expect(result.isErr() && result.error.code).toBe('rejected')
	})

	it('ends sessions by provider session, by account and everywhere', async () => {
		await using env = await startLive()
		const { auth, issuer, session } = env
		const sub = subject()
		const [phone, laptop, tablet] = [
			await session({ sub, sid: `sid-${crypto.randomUUID()}` }),
			await session({ sub, sid: `sid-${crypto.randomUUID()}` }),
			await session({ sub }),
		]
		const otherSub = subject()
		const other = await session({ sub: otherSub })
		const live = async (id: string) =>
			(await auth.authenticate(withSession(id))).status === 'authenticated'

		// A logout token without the back-channel event is just some signed JWT.
		const notLogout = await auth.backchannelLogout(await issuer.logoutToken({ sub }, false))
		expect(notLogout.isErr() && notLogout.error.code).toBe('rejected')
		const garbage = await auth.backchannelLogout('not-a-token')
		expect(garbage.isErr() && garbage.error.code).toBe('rejected')

		// Back-channel logout of one provider session ends only the session that came from it.
		const phoneSid = await sidOf(issuer, auth, sub)
		expect(
			(await auth.backchannelLogout(await issuer.logoutToken({ sid: phoneSid }))).unwrap(),
		).toBe(1)
		// `phoneSid` belongs to a fourth session opened inside sidOf; the first three still live.
		expect(await Promise.all([phone, laptop, tablet].map(live))).toEqual([true, true, true])

		// "Log out everywhere" from one device ends all sessions of that account only.
		const everywhere = await auth.logoutEverywhere(withSession(laptop))
		expect(everywhere.unwrap().setCookie).toContain('Max-Age=0')
		expect(await Promise.all([phone, laptop, tablet].map(live))).toEqual([false, false, false])
		expect(await live(other)).toBe(true)

		// A logout token naming only the subject ends every session of that account.
		expect(
			(await auth.backchannelLogout(await issuer.logoutToken({ sub: otherSub }))).unwrap(),
		).toBe(1)
		expect(await live(other)).toBe(false)
	})

	it('expires a session at its absolute end even while it is in use', async () => {
		await using env = await startLive({
			session: { idleTtlSeconds: 60, absoluteTtlSeconds: 60 },
		})
		const { auth, session } = env
		const id = await session({ sub: subject() })
		expect((await auth.authenticate(withSession(id))).status).toBe('authenticated')

		vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] })
		try {
			expect(await auth.authenticate(withSession(id))).toEqual({ status: 'guest' })
		} finally {
			vi.useRealTimers()
		}
	})
})

/** Opens one more session for `sub` with a known provider session ID and returns that ID. */
async function sidOf(
	issuer: Awaited<ReturnType<typeof createMockIssuer>>,
	auth: ForumAuth,
	sub: string,
): Promise<string> {
	const sid = `sid-${crypto.randomUUID()}`
	const started = await startLogin(auth)
	const result = await started.finish(issuer.authorize(started.url, { sub, sid }))
	expect(result.isOk()).toBe(true)
	return sid
}

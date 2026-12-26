import { createTestRuntime } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { afterEach, describe, expect, it } from 'vitest'
import {
	ACCOUNTS_MIGRATIONS_DIR,
	CORE_MIGRATIONS_DIR,
	ForumCorePlugin,
	type ForumApi,
	ForumAccountsPlugin,
	type ForumAccounts,
	type AuthResult,
	type Authentication,
	type ForumAuth,
	type Logout,
	type StartedLogin,
	type TransactionalMailer,
} from '../../src/index.ts'
import { clientAddress } from '../../src/auth/accounts/client-address.ts'
import { hashPassword, needsRehash, verifyPassword } from '../../src/auth/accounts/password.ts'

const ORIGIN = 'https://forum.test'

/**
 * Stand-in for Pluxum Auth: a session is the cookie `s=<userId>`, and revoking an account's
 * sessions is counted. The real session store is tested in `plugin.test.ts`.
 */
class FakeAuth extends definePlugin({
	id: 'auth',
	provides: 'auth',
}) {
	static revoked: string[] = []
	private readonly passwordLogins = new Set<() => boolean>()
	private readonly passwordVerifiers: Array<
		(userId: string, password: string) => Promise<boolean>
	> = []
	private readonly mailers: TransactionalMailer[] = []
	private oidcOn = false
	private admins: string[] = []

	override setup(): ForumAuth {
		FakeAuth.revoked = []
		return this
	}

	registerRequestAuthenticator(): () => void {
		return () => {}
	}

	providerLabel(): string | null {
		return null
	}

	providerLabelI18n(): undefined {
		return undefined
	}

	beginLogin(): Promise<AuthResult<StartedLogin>> {
		return Promise.resolve(Result.err({ code: 'unavailable', message: 'not used' }))
	}

	logoutEverywhere(): Promise<AuthResult<Logout>> {
		return Promise.resolve(Result.err({ code: 'unauthenticated', message: 'not used' }))
	}

	backchannelLogout(): Promise<AuthResult<number>> {
		return Promise.resolve(Result.ok(0))
	}

	testLoginAvailable(): boolean {
		return false
	}

	testLogin(): Promise<AuthResult<Readonly<{ userId: string; setCookie: string }>>> {
		return Promise.resolve(Result.err({ code: 'unavailable', message: 'not used' }))
	}

	setOidcAvailable(value: boolean): void {
		this.oidcOn = value
	}

	setAdminSubjects(subjects: string[]): void {
		this.admins = subjects
	}

	loginAvailable(): boolean {
		return this.oidcOn
	}

	adminSubjects(): readonly string[] {
		return this.admins
	}

	publicOrigin(): string | null {
		return ORIGIN
	}

	openSession(userId: string): Promise<string> {
		return Promise.resolve(`s=${userId}; Path=/; HttpOnly`)
	}

	authenticate(request: Request): Promise<Authentication> {
		const userId = /(?:^|;\s*)s=([\w-]+)/.exec(request.headers.get('cookie') ?? '')?.[1]
		return Promise.resolve(userId ? { status: 'authenticated', userId } : { status: 'guest' })
	}

	allowsOrigin(request: Request): boolean {
		const origin = request.headers.get('origin')
		return origin === null || origin === ORIGIN
	}

	logout(): Promise<Logout> {
		return Promise.resolve({ setCookie: 's=; Path=/; Max-Age=0', providerUrl: null })
	}

	revokeUserSessions(userId: string): Promise<number> {
		FakeAuth.revoked.push(userId)
		return Promise.resolve(1)
	}

	registerPasswordLogin(isEnabled: () => boolean = () => true): () => void {
		this.passwordLogins.add(isEnabled)
		return () => {
			this.passwordLogins.delete(isEnabled)
		}
	}

	registerPasswordVerifier(
		verifier: (userId: string, password: string) => Promise<boolean>,
	): () => void {
		this.passwordVerifiers.push(verifier)
		return () => {
			const idx = this.passwordVerifiers.indexOf(verifier)
			if (idx >= 0) this.passwordVerifiers.splice(idx, 1)
		}
	}

	async verifyPassword(userId: string, password: string): Promise<boolean | null> {
		const verifier = this.passwordVerifiers.at(-1)
		return verifier ? verifier(userId, password) : null
	}

	registerPasswordPresence(): () => void {
		return () => {}
	}

	hasPassword(): Promise<boolean> {
		return Promise.resolve(false)
	}

	registerReauthHandler(): () => void {
		return () => {}
	}

	sudoMethods(): Promise<readonly ('password' | 'passkey' | 'oidc')[]> {
		return Promise.resolve([])
	}

	beginReauth(): Promise<AuthResult<string>> {
		return Promise.resolve(Result.err({ code: 'unavailable', message: 'not configured' }))
	}

	completeCallback() {
		return Promise.resolve(Result.err({ code: 'unavailable' as const, message: 'not configured' }))
	}

	passwordLoginAvailable(): boolean {
		for (const check of this.passwordLogins) {
			if (check()) return true
		}
		return false
	}

	registerMailer(mailer: TransactionalMailer): () => void {
		this.mailers.push(mailer)
		return () => {
			const idx = this.mailers.indexOf(mailer)
			if (idx >= 0) this.mailers.splice(idx, 1)
		}
	}

	mailer(): TransactionalMailer | undefined {
		return this.mailers.at(-1)
	}
}

async function boot(
	initialConfig: Record<string, unknown> = {},
	authSetup?: (auth: FakeAuth, core: ForumApi) => Promise<void> | void,
) {
	let accountsRef: ForumAccountsPlugin | undefined
	const captureAccounts = (instance: ForumAccountsPlugin) => {
		accountsRef = instance
	}
	class CapturingAccountsPlugin extends ForumAccountsPlugin {
		override async setup(): Promise<ForumAccounts> {
			captureAccounts(this)
			return super.setup()
		}
	}

	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(CapturingAccountsPlugin, {
		migrations: ACCOUNTS_MIGRATIONS_DIR,
		config: initialConfig,
	})
	await harness.runtime.start('host-ingress')
	await harness.runtime.start('core')
	await harness.runtime.start('auth')
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('The forum service is not active')
	const auth = harness.runtime.getService('auth')
	if (!(auth instanceof FakeAuth)) throw new Error('FakeAuth service is not active')
	if (authSetup) {
		await authSetup(auth, core)
	}
	await harness.runtime.start('accounts')
	if (!accountsRef) throw new Error('CapturingAccountsPlugin did not run setup')
	for (const pluginId of ['host-ingress', 'core', 'auth', 'accounts']) {
		const state = harness.runtime.getState(pluginId)
		if (state?.status !== 'running') {
			throw new Error(
				`Plugin "${pluginId}" failed to start (status=${state?.status}, missing=${state?.missingDependencies?.join(',')}): ${state?.error?.stack ?? state?.error?.message}`,
			)
		}
	}

	const service = harness.runtime.getService('accounts')
	if (!service) throw new Error('The accounts service is not active')

	const send = async (
		path: string,
		payload: unknown,
		origin: string | null = ORIGIN,
		cookie: string | null = null,
		address = '203.0.113.7',
		extraHeaders: Record<string, string> = {},
	) => {
		const response = await service.fetch(
			new Request(`http://pluxum.test/api/forum/accounts${path}`, {
				method: payload === undefined ? 'GET' : 'POST',
				headers: {
					'content-type': 'application/json',
					'x-forwarded-for': address,
					...(origin === null ? {} : { origin }),
					...(cookie === null ? {} : { cookie }),
					...extraHeaders,
				},
				body: payload === undefined ? undefined : JSON.stringify(payload),
			}),
		)
		const text = await response.text()
		return {
			status: response.status,
			cookie: response.headers.get('set-cookie'),
			body: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text,
		}
	}
	const post = (path: string, payload: unknown, origin: string | null = ORIGIN) =>
		send(path, payload, origin)
	const postFrom = (address: string, path: string, payload: unknown) =>
		send(path, payload, ORIGIN, null, address)
	/** As the signed-in member `userId` (the fake session cookie). */
	const as = (userId: string) => ({
		get: (path: string) => send(path, undefined, ORIGIN, `s=${userId}`),
		post: (path: string, payload: unknown) => send(path, payload, ORIGIN, `s=${userId}`),
	})
	return {
		harness,
		as,
		[Symbol.asyncDispose]: () => harness.close(),
		core,
		auth,
		accounts: accountsRef,
		post,
		postFrom,
		send,
	}
}

afterEach(() => {
	delete process.env.PLUXUM_FORCE_ENABLE_ACCOUNTS
})

describe('passwords', () => {
	it('hashes with scrypt and verifies only the right password', async () => {
		const hash = await hashPassword('correct horse')
		expect(hash).toMatch(/^scrypt\$32768\$8\$3\$[\w-]+\$[\w-]+$/)
		expect(await verifyPassword('correct horse', hash)).toBe(true)
		expect(await verifyPassword('correct horsf', hash)).toBe(false)
		expect(await verifyPassword('x', 'garbage')).toBe(false)
		expect(needsRehash(hash)).toBe(false)
		expect(needsRehash('scrypt$16384$8$1$a$b')).toBe(true)
	})
})

describe('forum accounts plugin', () => {
	it('registers, signs in and tells the web app password login exists', async () => {
		await using env = await boot()
		const { core, auth, post } = env
		expect(auth.passwordLoginAvailable()).toBe(true)
		expect(env.accounts.options()).toEqual({ registration: true, reset: false, passwordMin: 8 })

		const created = await post('/register', {
			email: 'Ada@Example.com',
			password: 'analytical engine',
			displayName: ' Ada ',
		})
		expect(created.status).toBe(201)
		const userId: string = created.body.userId
		expect(created.cookie).toContain(`s=${userId}`)
		const user = (await core.getUser(userId)).unwrap()
		expect(user.displayName).toBe('Ada')
		// Emails keep the local part as typed and fold the domain; the contact address matches.
		expect(await core.contactEmail(userId)).toBe('Ada@example.com')

		const again = await post('/register', {
			email: 'ada@example.com',
			password: 'analytical engine',
			displayName: 'Another',
		})
		expect(again).toMatchObject({ status: 409, body: { error: { key: 'account.email_taken' } } })

		const login = await post('/login', { email: 'ADA@example.com', password: 'analytical engine' })
		expect(login.status).toBe(200)
		expect(login.body.userId).toBe(userId)
		expect(login.cookie).toContain(`s=${userId}`)
	})

	it('answers the same for wrong passwords and unknown addresses', async () => {
		await using env = await boot()
		await env.post('/register', { email: 'a@b.co', password: 'password one', displayName: 'A' })
		const wrong = await env.post('/login', { email: 'a@b.co', password: 'password two' })
		const unknown = await env.post('/login', { email: 'z@b.co', password: 'password one' })
		expect(wrong).toMatchObject({ status: 422, cookie: null })
		expect(unknown).toMatchObject({ status: 422, cookie: null })
		expect(wrong.body).toEqual(unknown.body)
	})

	it('checks email, password length, display name and origin', async () => {
		await using env = await boot()
		const base = { email: 'a@b.co', password: 'long enough!', displayName: 'A' }
		expect((await env.post('/register', { ...base, email: 'nope' })).body.error.key).toBe(
			'account.email_invalid',
		)
		expect((await env.post('/register', { ...base, password: 'short' })).body.error.key).toBe(
			'account.password_short',
		)
		expect((await env.post('/register', { ...base, displayName: ' ' })).body.error).toMatchObject({
			key: 'field.empty',
			params: { field: 'display_name' },
		})
		expect((await env.post('/register', { email: 'a@b.co' })).body.error.key).toBe(
			'request.invalid',
		)
		expect(await env.post('/register', base, 'https://evil.test')).toMatchObject({
			status: 403,
			body: { error: { key: 'request.cross_site' } },
		})
	})

	it('closes registration while letting existing accounts sign in', async () => {
		await using env = await boot()
		await env.post('/register', { email: 'a@b.co', password: 'password one', displayName: 'A' })
		await env.harness.runtime.updateConfig('accounts', { registration: 'closed' })
		expect(env.accounts.options().registration).toBe(false)
		const closed = await env.post('/register', {
			email: 'c@d.co',
			password: 'password one',
			displayName: 'C',
		})
		expect(closed).toMatchObject({
			status: 403,
			body: { error: { key: 'account.registration_closed' } },
		})
		expect((await env.post('/login', { email: 'a@b.co', password: 'password one' })).status).toBe(
			200,
		)
	})

	it('rate limits login attempts per address', async () => {
		await using env = await boot({ limits: { loginsPerEmail: 2 } })
		const attempt = () => env.post('/login', { email: 'a@b.co', password: 'whatever pw' })
		expect((await attempt()).status).toBe(422)
		expect((await attempt()).status).toBe(422)
		const limited = await attempt()
		expect(limited).toMatchObject({
			status: 429,
			body: { error: { key: 'rate.limited', params: { bucket: 'logins' } } },
		})
	})

	it('does not lock an account for its owner, and bounds one address and one email overall', async () => {
		await using env = await boot({ limits: { loginsPerEmail: 1, loginsPerAddress: 5 } })
		await env.post('/register', { email: 'a@b.co', password: 'password one', displayName: 'A' })
		const attempt = async (address: string, email: string, password = 'whatever pw') =>
			(await env.postFrom(address, '/login', { email, password })).status
		expect(await attempt('198.51.100.1', 'a@b.co')).toBe(422)
		expect(await attempt('198.51.100.1', 'a@b.co')).toBe(429)
		expect(await attempt('198.51.100.2', 'a@b.co', 'password one')).toBe(200)

		// One address trying many emails.
		for (const email of ['c@b.co', 'd@b.co', 'e@b.co']) {
			// oxlint-disable-next-line no-await-in-loop -- attempts count in order.
			expect(await attempt('198.51.100.1', email)).toBe(422)
		}
		expect(await attempt('198.51.100.1', 'f@b.co')).toBe(429)

		// One email tried from many addresses: ten times the usual limit.
		for (let host = 3; host <= 10; host++) {
			// oxlint-disable-next-line no-await-in-loop -- attempts count in order.
			expect(await attempt(`198.51.100.${host}`, 'a@b.co')).toBe(422)
		}
		expect(await attempt('198.51.100.11', 'a@b.co')).toBe(429)
	})

	it('resets a password once from a link, ending the old sessions', async () => {
		await using env = await boot()
		const { userId } = (
			await env.post('/register', { email: 'a@b.co', password: 'old password', displayName: 'A' })
		).body
		expect(await env.accounts.resetLinkFor('nobody@b.co')).toBeNull()
		const link = await env.accounts.resetLinkFor('A@B.co')
		expect(link).toMatch(/^https:\/\/forum\.test\/reset-password\?token=[\w-]{43}$/)
		const token = new URL(link!).searchParams.get('token')

		const done = await env.post('/reset', { token, password: 'new password' })
		expect(done).toMatchObject({ status: 200, body: { userId } })
		expect(FakeAuth.revoked).toContain(userId)
		expect((await env.post('/reset', { token, password: 'another one' })).body.error.key).toBe(
			'account.reset_invalid',
		)
		expect((await env.post('/login', { email: 'a@b.co', password: 'old password' })).status).toBe(
			422,
		)
		expect((await env.post('/login', { email: 'a@b.co', password: 'new password' })).status).toBe(
			200,
		)
		// Without Pluxum Mail running, nobody can ask for a link by mail.
		expect((await env.post('/reset-request', { email: 'a@b.co' })).body.error.key).toBe(
			'account.reset_unavailable',
		)
	})

	it('shows and changes the own account, asking for the password each time', async () => {
		await using env = await boot()
		const { userId } = (
			await env.post('/register', { email: 'a@b.co', password: 'old password', displayName: 'A' })
		).body
		const me = env.as(userId)
		expect((await env.send('/me', undefined)).status).toBe(401)
		expect((await me.get('/me')).body.account).toMatchObject({ email: 'a@b.co' })
		// A member who signs in another way has no account here.
		const other = (await env.core.ensureUser({ subject: 'oidc:1', displayName: 'O' })).unwrap()
		expect((await env.as(other.id).get('/me')).body).toEqual({ account: null, passwordMin: 8 })

		const wrong = await me.post('/password', { current: 'nope nope', password: 'new password' })
		expect(wrong).toMatchObject({ status: 422, body: { error: { key: 'account.password_wrong' } } })
		const changed = await me.post('/password', {
			current: 'old password',
			password: 'new password',
		})
		expect(changed).toMatchObject({ status: 200, body: { userId } })
		expect(changed.cookie).toContain(`s=${userId}`)
		expect(FakeAuth.revoked).toContain(userId)
		expect((await env.post('/login', { email: 'a@b.co', password: 'new password' })).status).toBe(
			200,
		)

		await env.post('/register', { email: 'c@d.co', password: 'password c', displayName: 'C' })
		expect(
			(await me.post('/email', { password: 'new password', email: 'C@D.co' })).body.error.key,
		).toBe('account.email_taken')
		const moved = await me.post('/email', { password: 'new password', email: 'Ada@New.co' })
		expect(moved).toMatchObject({ status: 200, body: { account: { email: 'Ada@new.co' } } })
		expect(await env.core.contactEmail(userId)).toBe('Ada@new.co')
		expect((await env.post('/login', { email: 'a@b.co', password: 'new password' })).status).toBe(
			422,
		)
		expect(
			(await env.post('/login', { email: 'ada@new.co', password: 'new password' })).status,
		).toBe(200)
	})

	it('deletes an account, handing it to Ghost', async () => {
		await using env = await boot()
		const { userId } = (
			await env.post('/register', { email: 'a@b.co', password: 'my password', displayName: 'Ada' })
		).body
		const me = env.as(userId)
		expect((await me.post('/delete', { password: 'not mine!' })).status).toBe(422)
		const gone = await me.post('/delete', { password: 'my password' })
		expect(gone.status).toBe(200)
		expect(gone.cookie).toBeTruthy()
		expect(FakeAuth.revoked).toContain(userId)

		expect((await env.core.getUser(userId)).isErr()).toBe(true)
		expect((await env.core.getUser('ghost')).unwrap().displayName).toBe('Ghost')
		expect(await env.core.findUserBySubject(`local:${userId}`)).toBeNull()
		expect((await env.post('/login', { email: 'a@b.co', password: 'my password' })).status).toBe(
			422,
		)
		// The address is free again, for a new account.
		const again = await env.post('/register', {
			email: 'a@b.co',
			password: 'my password',
			displayName: 'Ada',
		})
		expect(again.status).toBe(201)
		expect(again.body.userId).not.toBe(userId)
	})

	it('keeps the login of an account the forum refuses to remove', async () => {
		await using env = await boot()
		const { userId } = (
			await env.post('/register', { email: 'a@b.co', password: 'my password', displayName: 'Ada' })
		).body
		;(await env.core.grantRole(userId, 'admin')).unwrap()
		expect(await env.as(userId).post('/delete', { password: 'my password' })).toMatchObject({
			status: 409,
			body: { error: { key: 'role.last_admin' } },
		})
		expect((await env.post('/login', { email: 'a@b.co', password: 'my password' })).status).toBe(
			200,
		)
	})

	it('enforces anti-lockout guards when disabling accounts, preserves self-service, and supports emergency override', async () => {
		await using env = await boot()
		const registered = await env.post('/register', {
			email: 'localadmin@b.co',
			password: 'my password',
			displayName: 'Local Admin',
		})
		const localUserId: string = registered.body.userId
		;(await env.core.grantRole(localUserId, 'admin')).unwrap()

		const switchOff = () => env.harness.runtime.disableRefusal('accounts')
		// 1. Cannot disable without OIDC login available, neither the setting nor the module.
		expect(await switchOff()).toMatchObject({ code: 'sign_in_lockout' })
		await expect(env.harness.runtime.updateConfig('accounts', { enabled: false })).rejects.toThrow(
			/OIDC/i,
		)
		expect(env.auth.passwordLoginAvailable()).toBe(true)

		// 2. OIDC available alone is not enough when only a local admin exists.
		env.auth.setOidcAvailable(true)
		await expect(env.harness.runtime.updateConfig('accounts', { enabled: false })).rejects.toThrow(
			/admin/i,
		)
		expect(env.auth.passwordLoginAvailable()).toBe(true)

		// 3. Adding a configured OIDC admin (or permanent DB non-local admin) unlocks disabling.
		env.auth.setAdminSubjects(['oidc:admin-1'])
		expect(await switchOff()).toBeNull()
		await env.harness.runtime.updateConfig('accounts', { enabled: false })
		expect(env.auth.passwordLoginAvailable()).toBe(false)
		expect(env.accounts.options().registration).toBe(false)

		const blockedReg = await env.post('/register', {
			email: 'new@b.co',
			password: 'my password',
			displayName: 'New',
		})
		expect(blockedReg).toMatchObject({ status: 403, body: { error: { key: 'account.disabled' } } })
		const blockedLogin = await env.post('/login', {
			email: 'localadmin@b.co',
			password: 'my password',
		})
		expect(blockedLogin).toMatchObject({
			status: 403,
			body: { error: { key: 'account.disabled' } },
		})

		// Existing local accounts keep self-service access when already signed in.
		const me = env.as(localUserId)
		expect((await me.get('/me')).body.account).toMatchObject({ email: 'localadmin@b.co' })
		expect(
			(await me.post('/password', { current: 'my password', password: 'new password' })).status,
		).toBe(200)

		// Emergency override re-enables immediately without mutating saved config.
		process.env.PLUXUM_FORCE_ENABLE_ACCOUNTS = '1'
		expect(env.auth.passwordLoginAvailable()).toBe(true)
		expect(
			(await env.post('/login', { email: 'localadmin@b.co', password: 'new password' })).status,
		).toBe(200)
	})
})

const of = (xff: string) =>
	clientAddress(new Request('http://app/', { headers: { 'x-forwarded-for': xff } }))

describe('clientAddress', () => {
	it('ignores hops the client wrote in front of the CDN', () => {
		// client-forged, real client (added by Cloudflare), Cloudflare edge (added by Traefik)
		expect(of('1.2.3.4, 203.0.113.9, 162.158.1.1')).toBe('203.0.113.9')
		expect(of('9.9.9.9, 203.0.113.9, 162.158.1.1')).toBe('203.0.113.9')
	})
})

describe('email verification', () => {
	it('holds back posting until the mailed link is followed, again after a new address', async () => {
		await using env = await boot()
		const mails: Array<{ to: string; text: string }> = []
		const stop = env.auth.registerMailer({
			canSend: () => true,
			sendTransactional: (mail) => {
				mails.push(mail)
				return true
			},
		})
		const tokenOf = (index: number) =>
			/verify-email\?token=([\w-]{43})/.exec(mails[index].text)?.[1] ?? ''
		const canPost = async (userId: string) =>
			env.core.can(await env.core.principalOf(userId), 'thread.create')

		const created = await env.post('/register', {
			email: 'grace@example.com',
			password: 'cobol cobol',
			displayName: 'Grace',
		})
		const userId: string = created.body.userId
		expect(mails[0].to).toBe('grace@example.com')
		expect(await canPost(userId)).toBe(false)
		// Nothing else is mailed to an address nobody has confirmed, and its bots wait as well.
		expect(await env.core.contactEmail(userId)).toBeNull()
		const bot = (await env.core.ensureUser({ subject: 'bot:grace', displayName: 'Bot' })).unwrap()
		expect(await canPost(bot.id)).toBe(true)
		env.core.registerAccountOwners({
			id: 'test.owners',
			ownerOf: (id) => (id === bot.id ? userId : null),
		})
		expect(await canPost(bot.id)).toBe(false)
		expect(
			(await env.core.getUser(userId, await env.core.principalOf(userId))).unwrap().ext,
		).toEqual({
			'forum-accounts': { unverified: true },
		})
		expect((await env.as(userId).get('/me')).body.account.emailVerified).toBe(false)

		expect((await env.post('/verify', { token: 'x'.repeat(43) })).body.error.key).toBe(
			'account.verify_invalid',
		)
		expect((await env.post('/verify', { token: tokenOf(0) })).status).toBe(200)
		expect(await canPost(userId)).toBe(true)
		expect(await canPost(bot.id)).toBe(true)
		expect(await env.core.contactEmail(userId)).toBe('grace@example.com')
		// A link works once.
		expect((await env.post('/verify', { token: tokenOf(0) })).status).toBe(422)

		// A new address has to be confirmed again; the link sent before the move is dead.
		await env.as(userId).post('/verify-resend', {})
		expect(mails).toHaveLength(1) // Already verified: nothing sent.
		await env.as(userId).post('/email', { password: 'cobol cobol', email: 'g@example.org' })
		expect(await canPost(userId)).toBe(false)
		const toNew = mails.findIndex(
			(mail) => mail.to === 'g@example.org' && mail.text.includes('verify-email'),
		)
		expect(toNew).toBeGreaterThan(0)
		expect(await env.core.contactEmail(userId)).toBeNull()
		expect((await env.post('/verify', { token: tokenOf(toNew) })).status).toBe(200)
		expect(await canPost(userId)).toBe(true)

		// An address stored before it had to be confirmed is dropped on the next start.
		const pending = await env.post('/register', {
			email: 'old@example.com',
			password: 'stored early',
			displayName: 'Old',
		})
		await env.core.setContactEmail(pending.body.userId, 'old@example.com')
		await env.harness.runtime.stop('accounts')
		await env.harness.runtime.start('accounts')
		expect(await env.core.contactEmail(pending.body.userId)).toBeNull()

		// Without mail nothing is held back, and new accounts start confirmed.
		stop()
		const plain = await env.post('/register', {
			email: 'x@example.com',
			password: 'no mail here',
			displayName: 'X',
		})
		expect(await canPost(plain.body.userId)).toBe(true)
		expect((await env.as(plain.body.userId).get('/me')).body.account.emailVerified).toBe(true)
	})

	it('sends single-language verification and reset emails matching cookie or Accept-Language', async () => {
		await using env = await boot()
		const mails: Array<{ to: string; subject: string; text: string }> = []
		env.auth.registerMailer({
			canSend: () => true,
			sendTransactional: (mail) => {
				mails.push(mail)
				return true
			},
		})
		await env.harness.runtime.updateConfig('core', {
			site: {
				name: 'Pluxum',
				i18n: { en: { name: 'Pluxum EN' } },
			},
		})

		// Default (no cookie, no Accept-Language) -> Chinese only.
		await env.send('/register', {
			email: 'zh@example.com',
			password: 'password one',
			displayName: 'ZhUser',
		})
		// Explicit forum_locale=en cookie -> English only with localized site name.
		await env.send(
			'/register',
			{ email: 'en-cookie@example.com', password: 'password one', displayName: 'EnCookie' },
			ORIGIN,
			'forum_locale=en',
		)
		// Accept-Language header -> English only.
		await env.send(
			'/register',
			{ email: 'en-header@example.com', password: 'password one', displayName: 'EnHeader' },
			ORIGIN,
			null,
			'203.0.113.8',
			{ 'accept-language': 'en-US,en;q=0.9' },
		)
		// Reset request honors Accept-Language as well.
		await env.send(
			'/reset-request',
			{ email: 'en-header@example.com' },
			ORIGIN,
			null,
			'203.0.113.9',
			{ 'accept-language': 'en-GB,en;q=0.8' },
		)

		const zhVerify = mails.find((m) => m.to === 'zh@example.com')
		const enCookieVerify = mails.find((m) => m.to === 'en-cookie@example.com')
		const enHeaderVerify = mails.find(
			(m) => m.to === 'en-header@example.com' && m.text.includes('verify-email'),
		)
		const enReset = mails.find(
			(m) => m.to === 'en-header@example.com' && m.text.includes('reset-password'),
		)

		expect(zhVerify?.subject).toBe('Pluxum 验证邮箱')
		expect(zhVerify?.subject).not.toContain(' / ')
		expect(zhVerify?.text).not.toContain('Verify your email')

		expect(enCookieVerify?.subject).toBe('Verify your email on Pluxum EN')
		expect(enCookieVerify?.subject).not.toContain(' / ')
		expect(enCookieVerify?.text).not.toContain('验证')

		expect(enHeaderVerify?.subject).toBe('Verify your email on Pluxum EN')
		expect(enHeaderVerify?.text).not.toContain('验证')

		expect(enReset?.subject).toBe('Reset your Pluxum EN password')
		expect(enReset?.subject).not.toContain(' / ')
		expect(enReset?.text).not.toContain('重设')
	})
})

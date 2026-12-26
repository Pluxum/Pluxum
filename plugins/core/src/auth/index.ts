import {
	errorDetail,
	failureOf,
	LIMITS,
	pruneLocalizedStrings,
	validateDisplayName,
	type ErrorDetail,
	type ErrorKey,
	type ErrorParams,
	type LocalizedStrings,
} from '@pluxum/domain'
import { isOidcAuthTimeFresh, type SudoMethod } from '@pluxum/runtime'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { z } from 'zod'
import type { SignOutReason } from '../account-hooks.ts'
import { GHOST_SUBJECT } from '../removals.ts'
import { ForumAuthConfig } from './config.ts'
import { matchesSha256, pkceChallenge, randomToken, sha256Hex } from './crypto.ts'
import { OidcClient, OidcRejectedError, OidcUnavailableError, type OidcSettings } from './oidc.ts'
import { SessionStore } from './sessions.ts'

export { ForumAuthConfig } from './config.ts'

/** Path of the OIDC redirect URI on the forum's public origin; registered with the provider. */
export const LOGIN_CALLBACK_PATH = '/api/forum/auth/callback'
/** Secret record (in this plugin's namespace) holding a confidential client's secret. */
export const CLIENT_SECRET_KEY = 'oidc-client-secret'

const LOGIN_STATE_TTL_SECONDS = 10 * 60
const SESSION_COOKIE = 'forum_session'
const LOGIN_COOKIE = 'forum_login'
/** What `randomToken` makes; anything else in one of our cookies is not ours. */
const TOKEN = /^[\w-]{43}$/
const FALLBACK_DISPLAY_NAME = '新用户'

/** Who a request acts as. `unavailable`: it carries a session that cannot be checked right now. */
export type Authentication =
	| Readonly<{ status: 'guest' | 'forbidden' }>
	| Readonly<{ status: 'authenticated'; userId: string; scopes?: readonly string[] }>
	| Readonly<{ status: 'unavailable' }>

export type AuthFailure = Readonly<{
	/** What went wrong as data (see `@pluxum/domain` errors); `message` is the Chinese fallback. */
	key?: ErrorKey
	params?: ErrorParams
	/**
	 * `unavailable`: login is not configured, or Redis / the provider cannot be reached.
	 * `rejected`: this login attempt or token is not acceptable.
	 * `unauthenticated`: the operation needs a session and the request has none.
	 */
	code: 'unavailable' | 'rejected' | 'unauthenticated'
	message: string
}>
export type AuthResult<T> = Result<T, AuthFailure>

export type StartedLogin = Readonly<{
	/** The provider's page to send the browser to. */
	url: string
	/** `Set-Cookie` value that ties the attempt to this browser. */
	setCookie: string
}>

export type TestLoginInput = Readonly<{
	/** Names the account: `[a-z0-9-]{1,24}`; the same name logs into the same account again. */
	name: string
	/** Also grant the admin role, to see moderation and admin UI. */
	admin?: boolean
}>

/** Subject prefix of accounts made by test login; no provider issues subjects like this. */
export const TEST_SUBJECT_PREFIX = 'pluxum-test:'
const TEST_NAME = /^[a-z0-9-]{1,24}$/

export type Logout = Readonly<{
	/** `Set-Cookie` value that removes the session cookie. */
	setCookie: string
	/** Provider URL that ends its own session too, when that is configured and supported. */
	providerUrl: string | null
}>

/** What sends account mail (reset links, change notices): Pluxum Mail, while it runs. */
export type TransactionalMailer = Readonly<{
	/** Whether a message would go out now (mail is configured and on). */
	canSend: () => boolean
	/** Queues a plain-text message; false when it could not be queued. */
	sendTransactional: (input: Readonly<{ to: string; subject: string; text: string }>) => boolean
}>

/** Pluggable request authenticator (e.g. Personal Access Tokens); returns null to pass to the next. */
export type RequestAuthenticator = Readonly<{
	id: string
	authenticate: (request: Request) => Promise<Authentication | null>
}>

const DEFAULT_REAUTH_RETURN_TO = '/admin/plugins'

export type CallbackOutcome =
	| Readonly<{ kind: 'login'; returnTo: string; setCookie: string }>
	| Readonly<{ kind: 'reauth'; returnTo: string }>

export type CallbackFailure = AuthFailure & Readonly<{ returnTo?: string }>

export type ReauthResult =
	| Readonly<{ ok: true }>
	| Readonly<{ ok: false; reason: 'forbidden' | 'unauthorized' | 'denied' }>

export type ReauthEvent =
	| Readonly<{
			ok: true
			request: Request
			userId: string
			subject: string
			authTime: number | undefined
			method: 'oidc'
	  }>
	| Readonly<{
			ok: false
			request: Request
			userId: string
			reason: 'canceled' | 'mismatch' | 'stale' | 'expired' | 'denied' | 'unavailable'
			method: 'oidc'
	  }>

export type ReauthHandler = (event: ReauthEvent) => Promise<ReauthResult> | ReauthResult

export type PasswordVerifier = (userId: string, password: string) => Promise<boolean>
export type PasswordPresenceChecker = (userId: string) => Promise<boolean>

const LoginState = z.object({
	codeVerifier: z.string(),
	nonce: z.string(),
	returnTo: z.string(),
	/** Hash of the login cookie of the browser that started a sign-in. */
	browserHash: z.string().optional(),
	purpose: z.enum(['login', 'reauth']).optional(),
	reauthUserId: z.string().optional(),
	reauthSubject: z.string().optional(),
	reauthSessionHash: z.string().optional(),
})

const fail = (code: AuthFailure['code'], error: string | ErrorDetail): Result<never, AuthFailure> =>
	Result.err(typeof error === 'string' ? { code, message: error } : failureOf(code, error))
const NOT_CONFIGURED = errorDetail('login.not_configured')
const TRY_LATER = errorDetail('login.unavailable')

/** A same-origin path to return to after login; anything that could leave the origin becomes `/`. */
function safeReturnTo(value: string | null, fallback = '/'): string {
	if (value === null || value.length > 512) return fallback
	// One leading slash only: `//host` and `/\host` are read by browsers as another origin.
	// Printable ASCII only: a real path-and-query is percent-encoded, and nothing else is needed.
	return /^\/(?![/\\])[\x21-\x7E]*$/.test(value) ? value : fallback
}

function withQueryParam(path: string, key: string, value: string): string {
	const url = new URL(path, 'https://placeholder.local')
	url.searchParams.set(key, value)
	return `${url.pathname}${url.search}${url.hash}`
}

function isOidcSubject(subject: string): boolean {
	return (
		subject !== '' &&
		subject !== GHOST_SUBJECT &&
		!subject.startsWith('local:') &&
		!subject.startsWith(TEST_SUBJECT_PREFIX) &&
		!subject.startsWith('bot:')
	)
}

function readToken(request: Request, cookie: string): string | null {
	for (const part of (request.headers.get('cookie') ?? '').split(';')) {
		const separator = part.indexOf('=')
		if (separator > 0 && part.slice(0, separator).trim() === cookie) {
			const value = part.slice(separator + 1).trim()
			return TOKEN.test(value) ? value : null
		}
	}
	return null
}

/** The provider's name for the account, cut to what the forum accepts as a display name. */
function displayNameOf(name: string): string {
	const singleLine = name.replaceAll(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim()
	// The forum counts display names in code points.
	const cut = Array.from(singleLine).slice(0, LIMITS.displayNameMax).join('')
	const checked = validateDisplayName(cut)
	return checked.ok ? checked.value : FALLBACK_DISPLAY_NAME
}

export interface ForumAuth {
	registerRequestAuthenticator(authenticator: RequestAuthenticator): () => void
	registerMailer(mailer: TransactionalMailer): () => void
	mailer(): TransactionalMailer | undefined
	registerPasswordLogin(isEnabled?: () => boolean): () => void
	registerPasswordVerifier(verifier: PasswordVerifier): () => void
	registerPasswordPresence(checker: PasswordPresenceChecker): () => void
	registerReauthHandler(handler: ReauthHandler): () => void
	verifyPassword(userId: string, password: string): Promise<boolean | null>
	hasPassword(userId: string): Promise<boolean>
	sudoMethods(userId: string): Promise<readonly SudoMethod[]>
	passwordLoginAvailable(): boolean
	adminSubjects(): readonly string[]
	loginAvailable(): boolean
	providerLabel(): string | null
	providerLabelI18n(): LocalizedStrings | undefined
	publicOrigin(): string | null
	openSession(userId: string, userAgent: string | null): Promise<string>
	authenticate(request: Request): Promise<Authentication>
	allowsOrigin(request: Request): boolean
	beginLogin(request: Request, returnTo: string | null): Promise<AuthResult<StartedLogin>>
	beginReauth(request: Request, returnTo: string | null): Promise<AuthResult<string>>
	completeCallback(request: Request): Promise<Result<CallbackOutcome, CallbackFailure>>
	logout(request: Request): Promise<Logout>
	logoutEverywhere(request: Request): Promise<AuthResult<Logout>>
	revokeUserSessions(userId: string, reason?: SignOutReason): Promise<number>
	backchannelLogout(logoutToken: string): Promise<AuthResult<number>>
	testLoginAvailable(): boolean
	testLogin(
		token: string | null,
		input: TestLoginInput,
		userAgent: string | null,
	): Promise<AuthResult<Readonly<{ userId: string; setCookie: string }>>>
}
export type ForumAuthService = ForumAuth

declare module '@pluxum/sdk' {
	interface Services {
		auth: ForumAuth
	}
}

/**
 * OpenID Connect login (authorization code + PKCE) with server-side sessions in Redis, plus
 * password-login / mailer / request-authenticator extension registries.
 */
export class ForumAuthPlugin
	extends definePlugin({
		id: 'auth',
		inject: ['forum'],
		provides: 'auth',
		config: ForumAuthConfig,
		sudo: { config: true },
	})
	implements ForumAuth
{
	private readonly passwordLogins = new Set<() => boolean>()
	private readonly passwordVerifiers: PasswordVerifier[] = []
	private readonly passwordPresenceCheckers: PasswordPresenceChecker[] = []
	private readonly reauthHandlers: ReauthHandler[] = []
	private readonly mailers: TransactionalMailer[] = []
	private readonly requestAuthenticators = new Map<string, RequestAuthenticator>()
	private sessions!: SessionStore
	private oidc: OidcClient | undefined

	override setup(): ForumAuth {
		// Live sessions are stored as `forum:*`; a namespaced store would sign everyone out.
		const redis = this.ctx.rawRedis
		if (!redis) {
			throw new Error('Register ForumAuthPlugin with `rawRedisKeys: true`: sessions use `forum:*`')
		}
		this.sessions = new SessionStore(
			redis,
			() => this.ctx.config.session.connectionId,
			() => this.ctx.config.session,
		)
		this.oidc = this.prepare(this.ctx.config)
		// Login settings apply without a restart. Throwing here rolls the config update back.
		this.ctx.onConfigChange((next, prev) => {
			// The button text is display only: changing it keeps the cached discovery and keys.
			const settings = (oidc: typeof next.oidc) =>
				oidc === undefined ? null : { ...oidc, buttonLabel: undefined, buttonLabelI18n: undefined }
			const oidcChanged =
				prev.publicOrigin !== next.publicOrigin ||
				JSON.stringify(settings(prev.oidc)) !== JSON.stringify(settings(next.oidc))
			const nextOidc = this.prepare(next, oidcChanged ? undefined : this.oidc)
			if (this.oidc !== undefined && nextOidc === undefined && !this.passwordLoginAvailable()) {
				throw new Error('Cannot disable OIDC login while email/password login is unavailable')
			}
			this.oidc = nextOidc
		})
		return {
			registerRequestAuthenticator: this.registerRequestAuthenticator.bind(this),
			registerMailer: this.registerMailer.bind(this),
			mailer: this.mailer.bind(this),
			registerPasswordLogin: this.registerPasswordLogin.bind(this),
			registerPasswordVerifier: this.registerPasswordVerifier.bind(this),
			registerPasswordPresence: this.registerPasswordPresence.bind(this),
			registerReauthHandler: this.registerReauthHandler.bind(this),
			verifyPassword: this.verifyPassword.bind(this),
			hasPassword: this.hasPassword.bind(this),
			sudoMethods: this.sudoMethods.bind(this),
			passwordLoginAvailable: this.passwordLoginAvailable.bind(this),
			adminSubjects: this.adminSubjects.bind(this),
			loginAvailable: this.loginAvailable.bind(this),
			providerLabel: this.providerLabel.bind(this),
			providerLabelI18n: this.providerLabelI18n.bind(this),
			publicOrigin: this.publicOrigin.bind(this),
			openSession: this.openSession.bind(this),
			authenticate: this.authenticate.bind(this),
			allowsOrigin: this.allowsOrigin.bind(this),
			beginLogin: this.beginLogin.bind(this),
			beginReauth: this.beginReauth.bind(this),
			completeCallback: this.completeCallback.bind(this),
			logout: this.logout.bind(this),
			logoutEverywhere: this.logoutEverywhere.bind(this),
			revokeUserSessions: this.revokeUserSessions.bind(this),
			backchannelLogout: this.backchannelLogout.bind(this),
			testLoginAvailable: this.testLoginAvailable.bind(this),
			testLogin: this.testLogin.bind(this),
		}
	}

	/** Registers a secondary request authenticator (e.g. bearer PATs) checked when no cookie session exists. */
	registerRequestAuthenticator(authenticator: RequestAuthenticator): () => void {
		if (this.requestAuthenticators.has(authenticator.id)) {
			throw new Error(`Request authenticator "${authenticator.id}" is already registered`)
		}
		this.requestAuthenticators.set(authenticator.id, authenticator)
		return () => {
			if (this.requestAuthenticators.get(authenticator.id) === authenticator) {
				this.requestAuthenticators.delete(authenticator.id)
			}
		}
	}

	/** Evaluates registered external request authenticators in registration order. */
	protected async authenticateExternal(request: Request): Promise<Authentication | null> {
		const results = await Promise.all(
			[...this.requestAuthenticators.values()].map(async (entry) => {
				try {
					return await entry.authenticate(request)
				} catch {
					// A failing authenticator never locks out other auth paths.
					return null
				}
			}),
		)
		return results.find((auth) => auth !== null) ?? null
	}

	/** Lends the sign-in plugins a way to send account mail. The latest registration is used. */
	registerMailer(mailer: TransactionalMailer): () => void {
		this.mailers.push(mailer)
		return () => {
			const index = this.mailers.indexOf(mailer)
			if (index >= 0) this.mailers.splice(index, 1)
		}
	}

	/** The mailer registered last, or undefined while none runs. */
	mailer(): TransactionalMailer | undefined {
		return this.mailers.at(-1)
	}

	/**
	 * Registers email/password login capability. Passing an `isEnabled` predicate lets accounts
	 * toggle availability via config without unloading the plugin.
	 */
	registerPasswordLogin(isEnabled: () => boolean = () => true): () => void {
		this.passwordLogins.add(isEnabled)
		return () => {
			this.passwordLogins.delete(isEnabled)
		}
	}

	/** Registers a password re-authentication callback for sudo grants. Latest registration wins. */
	registerPasswordVerifier(verifier: PasswordVerifier): () => void {
		this.passwordVerifiers.push(verifier)
		return () => {
			const index = this.passwordVerifiers.indexOf(verifier)
			if (index >= 0) this.passwordVerifiers.splice(index, 1)
		}
	}

	/**
	 * Verifies a signed-in user's local password for sudo re-authentication.
	 * Returns `null` when no local password verifier is registered.
	 */
	async verifyPassword(userId: string, password: string): Promise<boolean | null> {
		const verifier = this.passwordVerifiers.at(-1)
		if (!verifier) return null
		return verifier(userId, password)
	}

	/** Registers a lookup answering whether a user has a local password record. Latest wins. */
	registerPasswordPresence(checker: PasswordPresenceChecker): () => void {
		this.passwordPresenceCheckers.push(checker)
		return () => {
			const index = this.passwordPresenceCheckers.indexOf(checker)
			if (index >= 0) this.passwordPresenceCheckers.splice(index, 1)
		}
	}

	/** Whether the user has a local password record that can be used for sudo re-authentication. */
	async hasPassword(userId: string): Promise<boolean> {
		const checker = this.passwordPresenceCheckers.at(-1)
		if (!checker) return false
		return checker(userId)
	}

	/** Registers the host callback invoked when an OIDC re-authentication completes. Latest wins. */
	registerReauthHandler(handler: ReauthHandler): () => void {
		this.reauthHandlers.push(handler)
		return () => {
			const index = this.reauthHandlers.indexOf(handler)
			if (index >= 0) this.reauthHandlers.splice(index, 1)
		}
	}

	/** Re-authentication methods currently available for the given signed-in user. */
	async sudoMethods(userId: string): Promise<readonly SudoMethod[]> {
		const methods: SudoMethod[] = []
		if (await this.hasPassword(userId)) {
			methods.push('password')
		}
		if (this.oidc !== undefined) {
			const subject = await this.forum.findUserSubject(userId)
			if (subject !== null && isOidcSubject(subject)) {
				methods.push('oidc')
			}
		}
		return methods
	}

	/** Whether a running plugin signs people in with email and password right now. */
	passwordLoginAvailable(): boolean {
		for (const check of this.passwordLogins) {
			if (check()) return true
		}
		return false
	}

	/** Configured provider subjects (`sub`) elevated to admin on sign-in. */
	adminSubjects(): readonly string[] {
		return this.ctx.config.adminSubjects
	}

	/** Checks what a start needs from `config` and returns the OIDC client it calls for. */
	private prepare(
		config: Readonly<{
			publicOrigin?: string
			oidc?: OidcSettings
			session: Readonly<{ connectionId: string }>
		}>,
		current?: OidcClient,
	): OidcClient | undefined {
		const { oidc, publicOrigin } = config
		if (publicOrigin?.startsWith('http://') && process.env.NODE_ENV === 'production') {
			throw new Error('Pluxum Auth publicOrigin must be https:// when NODE_ENV is "production"')
		}
		const client = oidc && publicOrigin ? (current ?? new OidcClient(oidc)) : undefined
		if (!client) {
			this.ctx.log.warn('forum login is unavailable: publicOrigin and oidc are not both set')
		}
		return client
	}

	loginAvailable(): boolean {
		return this.oidc !== undefined
	}

	providerLabel(): string | null {
		const label = this.ctx.config.oidc?.buttonLabel ?? ''
		return this.oidc !== undefined && label !== '' ? label : null
	}

	providerLabelI18n(): LocalizedStrings | undefined {
		if (this.oidc === undefined) return undefined
		return pruneLocalizedStrings(this.ctx.config.oidc?.buttonLabelI18n)
	}

	publicOrigin(): string | null {
		return this.ctx.config.publicOrigin ?? null
	}

	async openSession(userId: string, userAgent: string | null): Promise<string> {
		const id = await this.sessions.create({ userId, sid: undefined, userAgent })
		return this.cookie(id, this.ctx.config.session.absoluteTtlSeconds)
	}

	async authenticate(request: Request): Promise<Authentication> {
		const id = this.sessionIdOf(request)
		if (id === null) {
			return (await this.authenticateExternal(request)) ?? { status: 'guest' }
		}
		try {
			const userId = await this.sessions.touch(id)
			return userId === null ? { status: 'guest' } : { status: 'authenticated', userId }
		} catch (error) {
			this.ctx.log.error('forum session lookup failed', { error })
			return { status: 'unavailable' }
		}
	}

	allowsOrigin(request: Request): boolean {
		const origin = request.headers.get('origin')
		// Without a public origin there is no login and therefore no session to ride on.
		if (origin === null || this.ctx.config.publicOrigin === undefined) return true
		return origin === this.ctx.config.publicOrigin
	}

	async beginLogin(request: Request, returnTo: string | null): Promise<AuthResult<StartedLogin>> {
		const oidc = this.oidc
		if (!oidc) return fail('unavailable', NOT_CONFIGURED)
		// Kept when there is one, so sign-ins started in two tabs both complete.
		const browser = this.loginCookieOf(request) ?? randomToken()
		const state = randomToken()
		const nonce = randomToken()
		const codeVerifier = randomToken()
		const pending: z.infer<typeof LoginState> = {
			codeVerifier,
			nonce,
			returnTo: safeReturnTo(returnTo),
			browserHash: await sha256Hex(browser),
		}
		try {
			const url = await oidc.authorizationUrl({
				redirectUri: this.redirectUri(),
				state,
				nonce,
				codeChallenge: await pkceChallenge(codeVerifier),
			})
			await this.sessions.putLoginState(state, JSON.stringify(pending), LOGIN_STATE_TTL_SECONDS)
			return Result.ok({
				url,
				setCookie: this.cookie(browser, LOGIN_STATE_TTL_SECONDS, LOGIN_COOKIE),
			})
		} catch (error) {
			this.ctx.log.error('forum login could not start', { error })
			return fail('unavailable', TRY_LATER)
		}
	}

	async beginReauth(request: Request, returnTo: string | null): Promise<AuthResult<string>> {
		const oidc = this.oidc
		if (!oidc) return fail('unavailable', NOT_CONFIGURED)
		const sessionId = this.sessionIdOf(request)
		if (sessionId === null) return fail('unauthenticated', errorDetail('auth.required'))
		let userId: string | null
		try {
			userId = await this.sessions.touch(sessionId)
		} catch (error) {
			this.ctx.log.error('forum session lookup failed', { error })
			return fail('unavailable', TRY_LATER)
		}
		if (userId === null) return fail('unauthenticated', errorDetail('auth.required'))
		const subject = await this.forum.findUserSubject(userId)
		if (subject === null || !isOidcSubject(subject)) {
			return fail('rejected', '当前账号不是 OIDC 账号，无法通过身份提供商重新验证')
		}
		const state = randomToken()
		const nonce = randomToken()
		const codeVerifier = randomToken()
		const pending: z.infer<typeof LoginState> = {
			codeVerifier,
			nonce,
			returnTo: safeReturnTo(returnTo, DEFAULT_REAUTH_RETURN_TO),
			purpose: 'reauth',
			reauthUserId: userId,
			reauthSubject: subject,
			reauthSessionHash: await sha256Hex(sessionId),
		}
		try {
			const url = await oidc.authorizationUrl({
				redirectUri: this.redirectUri(),
				state,
				nonce,
				codeChallenge: await pkceChallenge(codeVerifier),
				prompt: 'login',
				maxAge: 0,
			})
			await this.sessions.putLoginState(state, JSON.stringify(pending), LOGIN_STATE_TTL_SECONDS)
			return Result.ok(url)
		} catch (error) {
			this.ctx.log.error('forum reauth could not start', { error })
			return fail('unavailable', TRY_LATER)
		}
	}

	async completeCallback(request: Request): Promise<Result<CallbackOutcome, CallbackFailure>> {
		const oidc = this.oidc
		if (!oidc) return fail('unavailable', NOT_CONFIGURED)
		const params = new URL(request.url).searchParams
		const state = params.get('state')
		if (state === null) return fail('rejected', '登录请求无效')
		let pendingData: z.infer<typeof LoginState>
		try {
			// Taken before anything else: a state is good for one attempt whatever its outcome.
			const stored = await this.sessions.takeLoginState(state)
			const pending = stored === null ? null : LoginState.safeParse(JSON.parse(stored))
			if (!pending?.success) return fail('rejected', '登录已过期，请重新登录')
			pendingData = pending.data
		} catch (error) {
			this.ctx.log.error('forum login state lookup failed', { error })
			return fail('unavailable', TRY_LATER)
		}

		if (pendingData.purpose === 'reauth') {
			return this.completeReauth(request, params, oidc, pendingData)
		}
		// A callback address taken from someone else's attempt would sign this browser in as them.
		const browser = this.loginCookieOf(request)
		if (browser === null || (await sha256Hex(browser)) !== pendingData.browserHash) {
			return fail('rejected', '登录已过期，请重新登录')
		}

		try {
			const code = params.get('code')
			if (code === null) {
				// The provider reports a refusal (`error=access_denied` and the like) the same way.
				return fail('rejected', '登录已取消')
			}
			const identity = await oidc.redeem({
				code,
				codeVerifier: pendingData.codeVerifier,
				redirectUri: this.redirectUri(),
				nonce: pendingData.nonce,
				clientSecret: await this.clientSecret(),
			})
			const core = this.forum
			const user = await core.ensureUser({
				subject: identity.subject,
				displayName: displayNameOf(identity.name),
				handleHint: identity.preferredUsername,
			})
			if (user.isErr()) return fail('rejected', user.error.message)
			// The provider owns the address: notification mail follows whatever it says now.
			if (identity.email !== undefined) {
				await core.setContactEmail(user.value.id, identity.email)
			}
			const refused = await core.signInRefusal(user.value.id)
			if (refused) {
				// The sign-in page words it from the code alone; the address must not carry free text.
				return Result.err({
					code: 'rejected',
					message: refused.message,
					returnTo: `/login?refused=${encodeURIComponent(refused.key ?? 'rejected')}`,
				})
			}
			// An account created before the provider shared a name picks it up once it does.
			const provided = displayNameOf(identity.name)
			if (user.value.displayName === FALLBACK_DISPLAY_NAME && provided !== FALLBACK_DISPLAY_NAME) {
				await core.renameUser(user.value.id, provided)
			}
			if (this.ctx.config.adminSubjects.includes(identity.subject)) {
				const granted = await core.grantRole(user.value.id, 'admin')
				if (granted.isErr()) throw new Error(`Cannot grant admin: ${granted.error.message}`)
			}
			const id = await this.sessions.create({
				userId: user.value.id,
				sid: identity.sid,
				userAgent: request.headers.get('user-agent'),
			})
			return Result.ok({
				kind: 'login',
				returnTo: pendingData.returnTo,
				setCookie: this.cookie(id, this.ctx.config.session.absoluteTtlSeconds),
			})
		} catch (error) {
			if (error instanceof OidcRejectedError) {
				this.ctx.log.warn('forum login was rejected', { error })
				return fail('rejected', '登录失败，请重试')
			}
			this.ctx.log.error('forum login could not complete', { error })
			return fail('unavailable', TRY_LATER)
		}
	}

	private async completeReauth(
		request: Request,
		params: URLSearchParams,
		oidc: OidcClient,
		pending: z.infer<typeof LoginState>,
	): Promise<Result<CallbackOutcome, CallbackFailure>> {
		const returnTo = safeReturnTo(pending.returnTo, DEFAULT_REAUTH_RETURN_TO)
		const handler = this.reauthHandlers.at(-1)
		const failReauth = async (
			code: AuthFailure['code'],
			reason: 'canceled' | 'mismatch' | 'stale' | 'expired' | 'denied' | 'unavailable',
			message: string,
			userId: string | undefined,
		): Promise<Result<CallbackOutcome, CallbackFailure>> => {
			if (handler && userId) {
				await Promise.resolve(
					handler({ ok: false, request, userId, reason, method: 'oidc' }),
				).catch(() => {})
			}
			return Result.err({
				code,
				message,
				returnTo: withQueryParam(returnTo, 'sudo', reason),
			})
		}

		const { reauthUserId, reauthSubject, reauthSessionHash } = pending
		if (!reauthUserId || !reauthSubject || !reauthSessionHash) {
			return failReauth('rejected', 'expired', '验证请求无效，请重试', reauthUserId)
		}
		const sessionId = this.sessionIdOf(request)
		if (sessionId === null || (await sha256Hex(sessionId)) !== reauthSessionHash) {
			return failReauth('rejected', 'expired', '会话已变更，请重新验证', reauthUserId)
		}
		try {
			const currentUserId = await this.sessions.touch(sessionId)
			if (currentUserId !== reauthUserId) {
				return failReauth('rejected', 'expired', '会话已变更，请重新验证', reauthUserId)
			}
		} catch (error) {
			this.ctx.log.error('forum session lookup failed during reauth', { error })
			return failReauth('unavailable', 'unavailable', '身份验证暂时不可用', reauthUserId)
		}

		const code = params.get('code')
		if (code === null) {
			return failReauth('rejected', 'canceled', '身份验证已取消', reauthUserId)
		}
		if (!handler) {
			return failReauth('unavailable', 'unavailable', '当前服务未接入 OIDC 二次验证', reauthUserId)
		}

		try {
			const identity = await oidc.redeem({
				code,
				codeVerifier: pending.codeVerifier,
				redirectUri: this.redirectUri(),
				nonce: pending.nonce,
				clientSecret: await this.clientSecret(),
			})
			if (identity.subject !== reauthSubject) {
				return failReauth(
					'rejected',
					'mismatch',
					'登录的身份提供商账号与当前账号不一致',
					reauthUserId,
				)
			}
			if (!isOidcAuthTimeFresh(identity.authTime)) {
				return failReauth(
					'rejected',
					'stale',
					'身份提供商未返回有效的最新认证时间（auth_time）',
					reauthUserId,
				)
			}
			const result = await handler({
				ok: true,
				request,
				userId: reauthUserId,
				subject: identity.subject,
				authTime: identity.authTime,
				method: 'oidc',
			})
			if (!result.ok) {
				const reason = result.reason === 'forbidden' ? 'denied' : result.reason
				return Result.err({
					code: 'rejected',
					message: '身份验证未通过',
					returnTo: withQueryParam(
						returnTo,
						'sudo',
						result.reason === 'forbidden' ? 'forbidden' : reason,
					),
				})
			}
			return Result.ok({ kind: 'reauth', returnTo: withQueryParam(returnTo, 'sudo', 'ok') })
		} catch (error) {
			if (error instanceof OidcRejectedError) {
				this.ctx.log.warn('forum reauth was rejected', { error })
				return failReauth('rejected', 'denied', '身份验证失败，请重试', reauthUserId)
			}
			this.ctx.log.error('forum reauth could not complete', { error })
			return failReauth('unavailable', 'unavailable', '身份提供商暂时不可用', reauthUserId)
		}
	}

	async logout(request: Request): Promise<Logout> {
		const id = this.sessionIdOf(request)
		if (id === null) return this.loggedOut(false)
		try {
			return await this.loggedOut(await this.sessions.revoke(id))
		} catch (error) {
			// The browser still forgets the session; the stored one then ends by its idle expiry.
			this.ctx.log.error('forum session could not be revoked on logout', { error })
			return this.loggedOut(false)
		}
	}

	async logoutEverywhere(request: Request): Promise<AuthResult<Logout>> {
		const authentication = await this.authenticate(request)
		if (authentication.status === 'unavailable') return fail('unavailable', TRY_LATER)
		if (authentication.status !== 'authenticated')
			return fail('unauthenticated', errorDetail('auth.required'))
		try {
			await this.revokeUserSessions(authentication.userId)
		} catch (error) {
			this.ctx.log.error('forum sessions could not be revoked', { error })
			return fail('unavailable', TRY_LATER)
		}
		return Result.ok(await this.loggedOut(true))
	}

	/** Ends every session of an account, and with them what outlives one (tokens, push). */
	async revokeUserSessions(userId: string, reason: SignOutReason = 'everywhere'): Promise<number> {
		const ended = await this.sessions.revokeUser(userId)
		await this.forum.signedOutEverywhere(userId, reason)
		return ended
	}

	async backchannelLogout(logoutToken: string): Promise<AuthResult<number>> {
		const oidc = this.oidc
		if (!oidc) return fail('unavailable', NOT_CONFIGURED)
		try {
			const { sid, subject } = await oidc.verifyLogoutToken(logoutToken)
			if (sid !== undefined) return Result.ok(await this.sessions.revokeProviderSession(sid))
			// Without a session ID the token logs the whole account out.
			const user = subject === undefined ? null : await this.forum.findUserBySubject(subject)
			return Result.ok(user ? await this.revokeUserSessions(user.id) : 0)
		} catch (error) {
			if (error instanceof OidcRejectedError) return fail('rejected', 'Invalid logout token')
			if (!(error instanceof OidcUnavailableError)) {
				this.ctx.log.error('forum back-channel logout failed', { error })
			}
			return fail('unavailable', 'Logout cannot be processed right now')
		}
	}

	testLoginAvailable(): boolean {
		return this.ctx.config.testLoginTokenSha256 !== undefined
	}

	async testLogin(
		token: string | null,
		input: TestLoginInput,
		userAgent: string | null,
	): Promise<AuthResult<Readonly<{ userId: string; setCookie: string }>>> {
		const expected = this.ctx.config.testLoginTokenSha256
		if (expected === undefined) return fail('unavailable', '测试登录未启用')
		if (token === null || token.length > 512 || !(await matchesSha256(token, expected))) {
			return fail('rejected', '测试登录令牌无效')
		}
		if (!TEST_NAME.test(input.name)) return fail('rejected', '测试账号名只能用小写字母、数字和 -')
		try {
			const core = this.forum
			const user = await core.ensureUser({
				subject: `${TEST_SUBJECT_PREFIX}${input.name}`,
				displayName: `测试 ${input.name}`,
				handleHint: `test-${input.name}`,
			})
			if (user.isErr()) return fail('rejected', user.error.message)
			const refused = await core.signInRefusal(user.value.id)
			if (refused) return fail('rejected', refused.message)
			if (input.admin === true) {
				const granted = await core.grantRole(user.value.id, 'admin')
				if (granted.isErr()) return fail('rejected', granted.error.message)
			}
			const id = await this.sessions.create({ userId: user.value.id, sid: undefined, userAgent })
			this.ctx.log.warn('test login opened a session', { userId: user.value.id })
			return Result.ok({
				userId: user.value.id,
				setCookie: this.cookie(id, this.ctx.config.session.absoluteTtlSeconds),
			})
		} catch (error) {
			this.ctx.log.error('test login failed', { error })
			return fail('unavailable', TRY_LATER)
		}
	}

	private redirectUri(): string {
		return `${this.ctx.config.publicOrigin}${LOGIN_CALLBACK_PATH}`
	}

	private secure(): boolean {
		return this.ctx.config.publicOrigin?.startsWith('https://') ?? true
	}

	/** `__Host-` pins the cookie to this exact host over HTTPS; plain HTTP exists only in development. */
	private cookieName(name = SESSION_COOKIE): string {
		return this.secure() ? `__Host-${name}` : name
	}

	private cookie(value: string, maxAgeSeconds: number, name = SESSION_COOKIE): string {
		const attributes = [`Max-Age=${maxAgeSeconds}`, 'Path=/', 'HttpOnly', 'SameSite=Lax']
		if (this.secure()) attributes.push('Secure')
		return `${this.cookieName(name)}=${value}; ${attributes.join('; ')}`
	}

	private sessionIdOf(request: Request): string | null {
		return readToken(request, this.cookieName())
	}

	private loginCookieOf(request: Request): string | null {
		return readToken(request, this.cookieName(LOGIN_COOKIE))
	}

	private async loggedOut(endedSession: boolean): Promise<Logout> {
		let providerUrl: string | null = null
		const { oidc, publicOrigin } = this.ctx.config
		if (endedSession && this.oidc && oidc?.providerLogout && publicOrigin) {
			// Best effort: the local logout stands even when the provider cannot be asked.
			providerUrl = (await this.oidc.endSessionUrl(`${publicOrigin}/`).catch(() => null)) ?? null
		}
		return { setCookie: this.cookie('', 0), providerUrl }
	}

	private async clientSecret(): Promise<string | undefined> {
		const value = await this.ctx.secrets.get(CLIENT_SECRET_KEY)
		if (value === null) return undefined
		if (value === '') {
			throw new Error(`Secret record "${CLIENT_SECRET_KEY}" must be a non-empty string`)
		}
		return value
	}
}

// Email and password sign-in, shipped beside the core auth; still started and stopped on its own.
export * from './accounts/index.ts'

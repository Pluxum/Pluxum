import { GHOST_SUBJECT } from '../../removals.ts'
import {
	accountableIds,
	DEFAULT_LOCALE,
	errorDetail,
	failure,
	failureOf,
	FORUM_ERROR_HTTP_STATUS,
	localeFallbackChain,
	localeFromHeaders,
	normalizeEmail,
	pickLocalizedFields,
	validateDisplayName,
	type ApiError,
	type ErrorDetail,
	type ForumErrorCode,
	type LocaleId,
	type RateBucket,
} from '@pluxum/domain'
import { definePlugin, isUniqueViolation } from '@pluxum/sdk'
import { and, eq, gt, isNull, lt } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { clientAddress } from './client-address.ts'
import { ForumAccountsConfig } from './config.ts'
import {
	ACCOUNTS_MIGRATIONS_DIR,
	accounts,
	accountsSchema,
	accountsTables,
	emailVerifications,
	passwordResets,
	type AccountsTables,
} from './database.ts'
import {
	decoyHash,
	hashPassword,
	needsRehash,
	randomToken,
	sha256,
	verifyPassword,
} from './password.ts'

const LOCALE_COOKIE = 'forum_locale'

type AccountMailCopy = Readonly<{
	resetSubject: (site: string) => string
	resetText: (site: string, minutes: number, link: string) => string
	verifySubject: (site: string) => string
	verifyText: (site: string, hours: number, link: string) => string
	passwordChangedSubject: (site: string) => string
	passwordChangedText: string
	emailChangedSubject: (site: string) => string
	emailChangedText: (newEmail: string) => string
	accountDeletedSubject: (site: string) => string
	accountDeletedText: string
	notYou: string
}>

const ACCOUNT_MAIL_COPY: Partial<Record<string, AccountMailCopy>> &
	Record<'zh-CN' | 'en', AccountMailCopy> = {
	'zh-CN': {
		resetSubject: (site) => `${site} 重设密码`,
		resetText: (site, minutes, link) =>
			[
				`有人申请重设你在 ${site} 的账号密码。打开以下链接设置新密码（${minutes} 分钟内有效）：`,
				'',
				link,
				'',
				'如果不是你本人操作，忽略这封邮件即可。',
			].join('\n'),
		verifySubject: (site) => `${site} 验证邮箱`,
		verifyText: (site, hours, link) =>
			[
				`打开以下链接验证你在 ${site} 的邮箱（${hours} 小时内有效），验证后即可发帖和回复：`,
				'',
				link,
				'',
				'如果你没有注册过，忽略这封邮件即可。',
			].join('\n'),
		passwordChangedSubject: (site) => `${site} 密码已修改`,
		passwordChangedText: '你的账号密码已修改，其他设备已退出登录。',
		emailChangedSubject: (site) => `${site} 邮箱已更换`,
		emailChangedText: (newEmail) => `你的账号邮箱已改为 ${newEmail}，后续邮件将不再发至此地址。`,
		accountDeletedSubject: (site) => `${site} 账号已注销`,
		accountDeletedText: '你的账号已注销，该邮箱可以重新注册。',
		notYou: '如果不是你本人操作，请尽快联系管理员。',
	},
	en: {
		resetSubject: (site) => `Reset your ${site} password`,
		resetText: (site, minutes, link) =>
			[
				`Someone requested a password reset for your ${site} account. Open this link to set a new password (expires in ${minutes} minutes):`,
				'',
				link,
				'',
				'If this wasn’t you, ignore this email.',
			].join('\n'),
		verifySubject: (site) => `Verify your email on ${site}`,
		verifyText: (site, hours, link) =>
			[
				`Open this link to verify your email address on ${site} (expires in ${hours} hours):`,
				'',
				link,
				'',
				'If you didn’t sign up, ignore this email.',
			].join('\n'),
		passwordChangedSubject: (site) => `${site}: password changed`,
		passwordChangedText: 'Your password was changed and all other devices were signed out.',
		emailChangedSubject: (site) => `${site}: email address changed`,
		emailChangedText: (newEmail) =>
			`Your account email is now ${newEmail}. Future emails will no longer be sent here.`,
		accountDeletedSubject: (site) => `${site}: account deleted`,
		accountDeletedText: 'Your account has been deleted. This email can be used to sign up again.',
		notYou: 'If this wasn’t you, contact an administrator immediately.',
	},
}

function accountMailCopyFor(locale: string): AccountMailCopy {
	for (const candidate of localeFallbackChain(locale)) {
		const found = ACCOUNT_MAIL_COPY[candidate]
		if (found !== undefined) return found
	}
	return ACCOUNT_MAIL_COPY[DEFAULT_LOCALE]
}

export { ForumAccountsConfig } from './config.ts'
export { ACCOUNTS_MIGRATIONS_DIR, accountsSchema, accountsTables, type AccountsTables }
export { normalizeEmail } from '@pluxum/domain'

/** What `accounts` provides: the `api` plugin forwards `/api/forum/accounts/*` to it. */
export type ForumAccounts = Readonly<{
	fetch(request: Request): Response | Promise<Response>
}>

declare module '@pluxum/sdk' {
	interface Services {
		accounts: ForumAccounts
	}
}

/** Where the routes live, under the forum API. */
export const ACCOUNTS_PREFIX = '/api/forum/accounts'
/** Subject prefix of these accounts in Pluxum Core; no identity provider issues subjects like it. */
export const LOCAL_SUBJECT_PREFIX = 'local:'
/** Web page that sets a new password from `?token=`. */
export const RESET_PAGE_PATH = '/reset-password'
/** Web page that confirms an address from `?token=`. */
export const VERIFY_PAGE_PATH = '/verify-email'
/** How long a confirmation link works. */
const VERIFY_HOURS = 48

/** What an account, and every bot it runs, may not do before its address is confirmed. */
const UNVERIFIED_DENIED: ReadonlySet<string> = new Set([
	'thread.create',
	'thread.edit',
	'thread.edit.own',
	'post.create',
	'post.edit',
	'post.edit.own',
	'post.react',
	'attachments.upload',
	'polls.create',
	'polls.vote',
	'collections.create',
	'messages.send',
	'messages.manage',
	'follows.create',
	'activitypub.follow',
	'agents.manage',
	'wiki.edit',
])

const PASSWORD_MAX = 256
/** How many times `loginsPerEmail` one email accepts from all addresses together. */
const LOGINS_FROM_EVERYWHERE = 10

const RegisterBody = z.object({
	email: z.string(),
	password: z.string(),
	displayName: z.string(),
})
const LoginBody = z.object({ email: z.string(), password: z.string() })
const ResetRequestBody = z.object({ email: z.string() })
const ResetBody = z.object({ token: z.string(), password: z.string() })
const PasswordBody = z.object({ current: z.string(), password: z.string() })
const EmailBody = z.object({ password: z.string(), email: z.string() })
const DeleteBody = z.object({ password: z.string() })
const VerifyBody = z.object({ token: z.string() })

/** Ext id of the account section on one's own profile page (web app: `plugins/core/src/auth/web/accounts/`). */
export const ACCOUNTS_EXT_ID = 'forum-accounts'

/** The signed-in member's own account, as the settings section shows it. */
export type AccountDto = Readonly<{
	email: string
	/** False until the address is confirmed through a mailed link. */
	emailVerified: boolean
	createdAt: string
	passwordChangedAt: string
}>

/**
 * `ext['forum-accounts']` on the signed-in member's own user while they still have to confirm
 * their address; nobody else ever sees it.
 */
export type AccountUserExt = Readonly<{ unverified: true }>

class Refusal extends Error {
	constructor(
		readonly status: number,
		readonly error: ApiError,
	) {
		super(error.message)
	}
}

const refuse = (code: ForumErrorCode, detail: ErrorDetail): Refusal =>
	new Refusal(FORUM_ERROR_HTTP_STATUS[code], failureOf(code, detail))

function isNonLocalAdminSubject(subject: string): boolean {
	return (
		subject !== GHOST_SUBJECT &&
		!subject.startsWith(LOCAL_SUBJECT_PREFIX) &&
		!subject.startsWith('pluxum-test:') &&
		!subject.startsWith('bot:')
	)
}

async function readJsonBody(request: Request): Promise<unknown> {
	const text = await request.text()
	if (text.trim() === '') return undefined
	try {
		return JSON.parse(text)
	} catch {
		throw new Refusal(400, failure('invalid', 'request.unparsable'))
	}
}

/**
 * Email and password accounts, so a forum can open without an identity provider.
 */
export class ForumAccountsPlugin extends definePlugin({
	id: 'accounts',
	inject: ['forum', 'auth'],
	provides: 'accounts',
	config: ForumAccountsConfig,
	database: accountsTables,
	sudo: { config: true, enable: true, disable: true },
}) {
	/** Forum users whose address is not confirmed yet, so the permission policy stays synchronous. */
	private unverified = new Set<string>()
	private forceEnabledFallback = false

	override async setup(): Promise<ForumAccounts> {
		if (!this.ctx.config.enabled && process.env.PLUXUM_FORCE_ENABLE_ACCOUNTS !== '1') {
			const guard = await this.checkCanDisable()
			if (!guard.ok) {
				this.ctx.log.error(
					`${guard.reason}; forcing email/password accounts enabled to avoid lockout`,
				)
				this.forceEnabledFallback = true
			}
		}

		this.ctx.onConfigChange(async (next) => {
			if (next.enabled) {
				this.forceEnabledFallback = false
				return
			}
			if (process.env.PLUXUM_FORCE_ENABLE_ACCOUNTS === '1') {
				this.forceEnabledFallback = false
				return
			}
			const guard = await this.checkCanDisable()
			if (!guard.ok) {
				throw new Error(guard.reason)
			}
			this.forceEnabledFallback = false
		})

		// Switching the whole module off takes password sign-in with it, like `enabled: false`.
		this.ctx.onBeforeDisable(async () => {
			const guard = await this.checkCanDisable()
			return guard.ok
				? null
				: { code: 'sign_in_lockout', message: '请先接入外部账号登录，否则管理员会进不来' }
		})

		const auth = this.auth
		this.ctx.onDispose(auth.registerPasswordLogin(() => this.effectiveEnabled()))
		this.ctx.onDispose(
			auth.registerPasswordVerifier(async (userId, password) => {
				if (password.length === 0 || password.length > PASSWORD_MAX) return false
				await this.limit('logins', `sudo:${userId}`)
				const [account] = await this.ctx.db
					.select({ passwordHash: accounts.passwordHash })
					.from(accounts)
					.where(eq(accounts.userId, userId))
				return verifyPassword(password, account?.passwordHash ?? (await decoyHash()))
			}),
		)
		this.ctx.onDispose(
			auth.registerPasswordPresence(async (userId) => {
				const [account] = await this.ctx.db
					.select({ id: accounts.id })
					.from(accounts)
					.where(eq(accounts.userId, userId))
				return account !== undefined
			}),
		)

		const pending = await this.ctx.db
			.select({ userId: accounts.userId })
			.from(accounts)
			.where(isNull(accounts.emailVerifiedAt))
		this.unverified = new Set(pending.map((row) => row.userId))
		// Accounts from before a contact address had to be confirmed may still have one.
		await Promise.all(pending.map((row) => this.forum.setContactEmail(row.userId, null)))

		this.ctx.onDispose(
			this.forum.registerPermissionPolicy({
				id: `${ACCOUNTS_EXT_ID}.verification`,
				evaluate: ({ principal, action }) =>
					UNVERIFIED_DENIED.has(action) &&
					accountableIds(principal).some((userId) => this.mustVerify(userId))
						? 'deny'
						: 'abstain',
			}),
		)
		this.ctx.onDispose(
			this.forum.registerEntityExtension({
				id: ACCOUNTS_EXT_ID,
				entity: 'user',
				load: (ids, viewer) => {
					const out = new Map<string, AccountUserExt>()
					const self = viewer.userId
					if (self !== null && ids.includes(self) && this.mustVerify(self))
						out.set(self, { unverified: true })
					return Promise.resolve(out)
				},
			}),
		)
		this.ctx.onDispose(
			this.forum.registerUiSlots({
				id: ACCOUNTS_EXT_ID,
				slots: ['user.profile.tabs', 'shell.notice'],
			}),
		)
		// However a forum user is removed, its login goes with it.
		this.ctx.onDispose(
			this.forum.registerUserRemoval({
				id: `${ACCOUNTS_EXT_ID}.removal`,
				remove: ({ userId }) => this.removeLogin(userId),
			}),
		)

		const app = new Hono()
			.basePath(ACCOUNTS_PREFIX)
			.get('/options', () =>
				Response.json(this.options(), { headers: { 'cache-control': 'no-store' } }),
			)
			.post('/register', (c) =>
				this.respond(async () => this.register(c.req.raw, await readJsonBody(c.req.raw))),
			)
			.post('/login', (c) =>
				this.respond(async () => this.login(c.req.raw, await readJsonBody(c.req.raw))),
			)
			.post('/reset-request', (c) =>
				this.respond(async () => this.requestReset(c.req.raw, await readJsonBody(c.req.raw))),
			)
			.post('/reset', (c) =>
				this.respond(async () => this.reset(c.req.raw, await readJsonBody(c.req.raw))),
			)
			.get('/me', (c) => this.respond(() => this.me(c.req.raw)))
			.post('/password', (c) =>
				this.respond(async () => this.changePassword(c.req.raw, await readJsonBody(c.req.raw))),
			)
			.post('/email', (c) =>
				this.respond(async () => this.changeEmail(c.req.raw, await readJsonBody(c.req.raw))),
			)
			.post('/delete', (c) =>
				this.respond(async () => this.deleteAccount(c.req.raw, await readJsonBody(c.req.raw))),
			)
			.post('/verify', (c) =>
				this.respond(async () => this.verify(c.req.raw, await readJsonBody(c.req.raw))),
			)
			.post('/verify-resend', (c) => this.respond(() => this.resendVerification(c.req.raw)))

		return { fetch: (request) => app.fetch(request) }
	}

	/** Whether email/password registration & login are effectively active right now. */
	effectiveEnabled(): boolean {
		return (
			process.env.PLUXUM_FORCE_ENABLE_ACCOUNTS === '1' ||
			this.forceEnabledFallback ||
			this.ctx.config.enabled
		)
	}

	private async checkCanDisable(): Promise<{ ok: true } | { ok: false; reason: string }> {
		const auth = this.auth
		if (!auth.loginAvailable()) {
			return {
				ok: false,
				reason: 'Cannot disable email/password accounts while OIDC login is unavailable',
			}
		}
		if (auth.adminSubjects().length > 0) {
			return { ok: true }
		}
		const globalAdmins = await this.forum.listGlobalAdminSubjects()
		if (globalAdmins.some(isNonLocalAdminSubject)) {
			return { ok: true }
		}
		return {
			ok: false,
			reason:
				'Cannot disable email/password accounts without at least one OIDC/non-local admin subject',
		}
	}

	/** What the sign-in page may offer right now. */
	options(): Readonly<{ registration: boolean; reset: boolean; passwordMin: number }> {
		const auth = this.auth
		return {
			registration: this.effectiveEnabled() && this.ctx.config.registration === 'open',
			reset: auth.mailer()?.canSend() === true && auth.publicOrigin() !== null,
			passwordMin: this.ctx.config.passwordMin,
		}
	}

	// ── Flows ───────────────────────────────────────────────────────────────────────────────

	/** Creates an account and signs it in. */
	async register(request: Request, raw: unknown): Promise<Response> {
		this.sameOrigin(request)
		if (!this.effectiveEnabled()) throw refuse('forbidden', errorDetail('account.disabled'))
		const body = this.parse(RegisterBody, raw)
		if (this.ctx.config.registration !== 'open')
			throw refuse('forbidden', errorDetail('account.registration_closed'))
		const email = this.email(body.email)
		this.password(body.password)
		const displayName = validateDisplayName(body.displayName)
		if (!displayName.ok) throw refuse('invalid', displayName.error)
		await this.limit('signups', clientAddress(request))

		const emailKey = email.toLowerCase()
		const [taken] = await this.ctx.db
			.select({ id: accounts.id })
			.from(accounts)
			.where(eq(accounts.emailKey, emailKey))
		if (taken) throw refuse('conflict', errorDetail('account.email_taken'))

		const passwordHash = await hashPassword(body.password)
		const id = crypto.randomUUID()
		// Without mail nobody could confirm, so such accounts start confirmed.
		const verify = this.verificationOn()
		const user = await this.forum.ensureUser({
			subject: `${LOCAL_SUBJECT_PREFIX}${id}`,
			displayName: displayName.value,
		})
		if (user.isErr()) throw new Refusal(FORUM_ERROR_HTTP_STATUS[user.error.code], user.error)
		const inserted = await this.ctx.db
			.transaction((tx) =>
				tx
					.insert(accounts)
					.values({
						id,
						userId: user.value.id,
						email,
						emailKey,
						passwordHash,
						emailVerifiedAt: verify ? null : new Date(),
					})
					.onConflictDoNothing()
					.returning({ id: accounts.id }),
			)
			.then((rows) => rows.length > 0)
		// Lost a race for the address: the forum user just made stays unused (no login reaches it).
		if (!inserted) throw refuse('conflict', errorDetail('account.email_taken'))
		if (verify) {
			this.unverified.add(user.value.id)
			await this.sendVerification(
				{ id, email, emailKey },
				localeFromHeaders(request.headers, LOCALE_COOKIE),
			)
		} else {
			await this.forum.setContactEmail(user.value.id, email)
		}
		this.ctx.log.info('account registered', { userId: user.value.id })
		return this.signedIn(request, user.value.id, 201)
	}

	/** Signs in with email and password. Unknown address and wrong password answer the same. */
	async login(request: Request, raw: unknown): Promise<Response> {
		this.sameOrigin(request)
		if (!this.effectiveEnabled()) throw refuse('forbidden', errorDetail('account.disabled'))
		const body = this.parse(LoginBody, raw)
		const email = normalizeEmail(body.email)
		if (email === null || body.password.length === 0 || body.password.length > PASSWORD_MAX)
			throw refuse('invalid', errorDetail('account.credentials'))
		await this.limitLogin(email.toLowerCase(), clientAddress(request))

		const [account] = await this.ctx.db
			.select()
			.from(accounts)
			.where(eq(accounts.emailKey, email.toLowerCase()))
		const matches = await verifyPassword(
			body.password,
			account?.passwordHash ?? (await decoyHash()),
		)
		if (!account || !matches) throw refuse('invalid', errorDetail('account.credentials'))
		if (needsRehash(account.passwordHash)) {
			const passwordHash = await hashPassword(body.password)
			await this.ctx.db.transaction((tx) =>
				tx.update(accounts).set({ passwordHash }).where(eq(accounts.id, account.id)),
			)
		}
		return this.signedIn(request, account.userId, 200)
	}

	/** Mails a reset link when the address has an account. Always answers the same way. */
	async requestReset(request: Request, raw: unknown): Promise<Response> {
		this.sameOrigin(request)
		const body = this.parse(ResetRequestBody, raw)
		const email = this.email(body.email)
		const auth = this.auth
		const mail = auth.mailer()
		const origin = auth.publicOrigin()
		if (!mail?.canSend() || origin === null)
			throw refuse('unavailable', errorDetail('account.reset_unavailable'))
		await this.limitAddress('resets', clientAddress(request))
		await this.limit('resets', email.toLowerCase())
		const link = await this.resetLinkFor(email)
		if (link !== null) {
			const locale = localeFromHeaders(request.headers, LOCALE_COOKIE)
			const copy = accountMailCopyFor(locale)
			const siteInfo = this.forum.site()
			const site = pickLocalizedFields(
				{ name: siteInfo.name, tagline: siteInfo.tagline, description: siteInfo.description },
				siteInfo.i18n,
				locale,
			).name
			const minutes = this.ctx.config.resetMinutes
			const sent = mail.sendTransactional({
				to: email,
				subject: copy.resetSubject(site),
				text: copy.resetText(site, minutes, link),
			})
			if (!sent) this.ctx.log.warn('password reset mail was not queued')
		}
		return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
	}

	/** Sets a new password from a reset link, ends every other session and signs in. */
	async reset(request: Request, raw: unknown): Promise<Response> {
		this.sameOrigin(request)
		const body = this.parse(ResetBody, raw)
		this.password(body.password)
		if (!/^[\w-]{43}$/.test(body.token))
			throw refuse('invalid', errorDetail('account.reset_invalid'))
		const passwordHash = await hashPassword(body.password)
		const account = await this.ctx.db.transaction(async (tx) => {
			// Taken in the same step as it is checked: a link works once.
			const [taken] = await tx
				.delete(passwordResets)
				.where(
					and(
						eq(passwordResets.tokenHash, sha256(body.token)),
						gt(passwordResets.expiresAt, new Date()),
					),
				)
				.returning({ accountId: passwordResets.accountId })
			if (!taken) return null
			// The link went to the account's address (a changed address drops old links), so
			// following it confirms that address too.
			const [updated] = await tx
				.update(accounts)
				.set({ passwordHash, passwordChangedAt: new Date() })
				.where(eq(accounts.id, taken.accountId))
				.returning()
			if (updated?.emailVerifiedAt === null) {
				await tx
					.update(accounts)
					.set({ emailVerifiedAt: new Date() })
					.where(eq(accounts.id, taken.accountId))
				await tx.delete(emailVerifications).where(eq(emailVerifications.accountId, taken.accountId))
			}
			await tx.delete(passwordResets).where(eq(passwordResets.accountId, taken.accountId))
			return updated ?? null
		})
		if (account === null) throw refuse('invalid', errorDetail('account.reset_invalid'))
		const { userId } = account
		await this.emailConfirmed(userId, account.email)
		await this.auth.revokeUserSessions(userId, 'password')
		this.ctx.log.info('password reset', { userId })
		return this.signedIn(request, userId, 200)
	}

	// ── Own account ─────────────────────────────────────────────────────────────────────────

	/**
	 * The signed-in member's account (`account: null` when they sign in another way) and the
	 * shortest password a change accepts.
	 */
	async me(request: Request): Promise<Response> {
		const userId = await this.viewerOf(request)
		const [account] = await this.ctx.db.select().from(accounts).where(eq(accounts.userId, userId))
		return Response.json(
			{ account: account ? accountDto(account) : null, passwordMin: this.ctx.config.passwordMin },
			{ headers: { 'cache-control': 'no-store' } },
		)
	}

	/** Sets a new password, ends every session and opens a fresh one for this request. */
	async changePassword(request: Request, raw: unknown): Promise<Response> {
		this.sameOrigin(request)
		const body = this.parse(PasswordBody, raw)
		this.password(body.password)
		const account = await this.confirmed(request, body.current)
		const passwordHash = await hashPassword(body.password)
		await this.ctx.db.transaction(async (tx) => {
			await tx
				.update(accounts)
				.set({ passwordHash, passwordChangedAt: new Date() })
				.where(eq(accounts.id, account.id))
			await tx.delete(passwordResets).where(eq(passwordResets.accountId, account.id))
		})
		await this.auth.revokeUserSessions(account.userId, 'password')
		const locale = localeFromHeaders(request.headers, LOCALE_COOKIE)
		const copy = accountMailCopyFor(locale)
		this.notice(account.email, locale, copy.passwordChangedSubject, [copy.passwordChangedText])
		this.ctx.log.info('password changed', { userId: account.userId })
		return this.signedIn(request, account.userId, 200)
	}

	/** Moves the account to another address; the old one is told. */
	async changeEmail(request: Request, raw: unknown): Promise<Response> {
		this.sameOrigin(request)
		const body = this.parse(EmailBody, raw)
		const email = this.email(body.email)
		const account = await this.confirmed(request, body.password)
		const emailKey = email.toLowerCase()
		const moved = emailKey !== account.emailKey
		const verify = moved && this.verificationOn()
		const [updated] = await this.ctx.db
			.transaction(async (tx) => {
				if (emailKey !== account.emailKey) {
					const [taken] = await tx
						.select({ id: accounts.id })
						.from(accounts)
						.where(eq(accounts.emailKey, emailKey))
					if (taken) return []
				}
				const confirmation = moved ? { emailVerifiedAt: verify ? null : new Date() } : {}
				return tx
					.update(accounts)
					.set({ email, emailKey, ...confirmation })
					.where(eq(accounts.id, account.id))
					.returning()
			})
			// Another account took the address between the check and the write.
			.catch((error: unknown) => {
				if (isUniqueViolation(error)) return []
				throw error
			})
		if (!updated) throw refuse('conflict', errorDetail('account.email_taken'))
		await this.ctx.db.transaction(async (tx) => {
			await tx.delete(passwordResets).where(eq(passwordResets.accountId, account.id))
			if (moved)
				await tx.delete(emailVerifications).where(eq(emailVerifications.accountId, account.id))
		})
		// Mail goes to a new address once it is confirmed, and to none until then.
		await this.forum.setContactEmail(
			account.userId,
			updated.emailVerifiedAt === null ? null : email,
		)
		if (moved) {
			const locale = localeFromHeaders(request.headers, LOCALE_COOKIE)
			const copy = accountMailCopyFor(locale)
			if (updated.emailVerifiedAt === null) {
				this.unverified.add(account.userId)
				await this.sendVerification(updated, locale)
			} else {
				this.unverified.delete(account.userId)
			}
			this.notice(account.email, locale, copy.emailChangedSubject, [copy.emailChangedText(email)])
		}
		this.ctx.log.info('account email changed', { userId: account.userId })
		return Response.json(
			{ account: accountDto(updated) },
			{ headers: { 'cache-control': 'no-store' } },
		)
	}

	/**
	 * Deletes the account: Pluxum Core hands everything it wrote to Ghost and removes the forum
	 * user, and the login goes with it. Ends every session and removes the cookie.
	 */
	async deleteAccount(request: Request, raw: unknown): Promise<Response> {
		this.sameOrigin(request)
		const body = this.parse(DeleteBody, raw)
		const account = await this.confirmed(request, body.password)
		// The forum decides first: refused (the last administrator), the login stays as it was.
		const removed = await this.forum.removeUser(account.userId)
		if (removed.isErr() && removed.error.code !== 'not_found')
			throw new Refusal(FORUM_ERROR_HTTP_STATUS[removed.error.code], removed.error)
		// Core asked for this already unless the forum user was missing or that attempt failed.
		await this.removeLogin(account.userId)
		const auth = this.auth
		const { setCookie } = await auth.logout(request)
		await auth.revokeUserSessions(account.userId, 'removal')
		const locale = localeFromHeaders(request.headers, LOCALE_COOKIE)
		const copy = accountMailCopyFor(locale)
		this.notice(account.email, locale, copy.accountDeletedSubject, [copy.accountDeletedText])
		this.ctx.log.info('account deleted', { userId: account.userId })
		return Response.json(
			{ ok: true },
			{ headers: { 'cache-control': 'no-store', 'set-cookie': setCookie } },
		)
	}

	/** Confirms an address from a mailed link. Works signed out, from any device. */
	async verify(request: Request, raw: unknown): Promise<Response> {
		this.sameOrigin(request)
		const body = this.parse(VerifyBody, raw)
		if (!/^[\w-]{43}$/.test(body.token))
			throw refuse('invalid', errorDetail('account.verify_invalid'))
		const account = await this.ctx.db.transaction(async (tx) => {
			const [taken] = await tx
				.delete(emailVerifications)
				.where(
					and(
						eq(emailVerifications.tokenHash, sha256(body.token)),
						gt(emailVerifications.expiresAt, new Date()),
					),
				)
				.returning({
					accountId: emailVerifications.accountId,
					emailKey: emailVerifications.emailKey,
				})
			if (!taken) return null
			// Only the address the link was sent to; a link to an older address does nothing.
			const [confirmed] = await tx
				.update(accounts)
				.set({ emailVerifiedAt: new Date() })
				.where(and(eq(accounts.id, taken.accountId), eq(accounts.emailKey, taken.emailKey)))
				.returning({ userId: accounts.userId, email: accounts.email })
			if (!confirmed) return null
			await tx.delete(emailVerifications).where(eq(emailVerifications.accountId, taken.accountId))
			return confirmed
		})
		if (account === null) throw refuse('invalid', errorDetail('account.verify_invalid'))
		await this.emailConfirmed(account.userId, account.email)
		this.ctx.log.info('account email verified', { userId: account.userId })
		return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
	}

	/** Mails the signed-in member a fresh confirmation link. Limited like reset mails. */
	async resendVerification(request: Request): Promise<Response> {
		this.sameOrigin(request)
		const userId = await this.viewerOf(request)
		const [account] = await this.ctx.db.select().from(accounts).where(eq(accounts.userId, userId))
		if (!account) throw refuse('not_found', errorDetail('entity.not_found', { entity: 'user' }))
		if (account.emailVerifiedAt === null) {
			if (!this.verificationOn())
				throw refuse('unavailable', errorDetail('account.reset_unavailable'))
			await this.limit('resets', `verify:${account.id}`)
			await this.sendVerification(account, localeFromHeaders(request.headers, LOCALE_COOKIE))
		}
		return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
	}

	/**
	 * A one-time reset link for an address, or null when it has no account. Expired links are
	 * swept on the way.
	 */
	async resetLinkFor(email: string): Promise<string | null> {
		const origin = this.auth.publicOrigin()
		if (origin === null) return null
		const [account] = await this.ctx.db
			.select({ id: accounts.id })
			.from(accounts)
			.where(eq(accounts.emailKey, email.toLowerCase()))
		if (!account) return null
		const token = randomToken()
		const expiresAt = new Date(Date.now() + this.ctx.config.resetMinutes * 60_000)
		await this.ctx.db.transaction(async (tx) => {
			await tx.delete(passwordResets).where(lt(passwordResets.expiresAt, new Date()))
			await tx
				.insert(passwordResets)
				.values({ tokenHash: sha256(token), accountId: account.id, expiresAt })
		})
		return `${origin}${RESET_PAGE_PATH}?token=${token}`
	}

	// ── Helpers ─────────────────────────────────────────────────────────────────────────────

	/** The address is proven: the account is no longer held back, and mail may go there. */
	private async emailConfirmed(userId: string, email: string): Promise<void> {
		this.unverified.delete(userId)
		await this.forum.setContactEmail(userId, email)
	}

	/** Deletes a forum user's login with its outstanding links; none is fine. */
	private async removeLogin(userId: string): Promise<void> {
		await this.ctx.db.transaction(async (tx) => {
			const [gone] = await tx
				.delete(accounts)
				.where(eq(accounts.userId, userId))
				.returning({ id: accounts.id })
			if (!gone) return
			await tx.delete(passwordResets).where(eq(passwordResets.accountId, gone.id))
			await tx.delete(emailVerifications).where(eq(emailVerifications.accountId, gone.id))
		})
		this.unverified.delete(userId)
	}

	private async viewerOf(request: Request): Promise<string> {
		const authentication = await this.auth.authenticate(request)
		if (authentication.status !== 'authenticated')
			throw refuse('unauthenticated', errorDetail('auth.required'))
		return authentication.userId
	}

	/**
	 * The signed-in member's account once `password` is theirs. Attempts count against the
	 * login limit of the account, so a left-open session cannot be used to guess it.
	 */
	private async confirmed(request: Request, password: string) {
		const userId = await this.viewerOf(request)
		const [account] = await this.ctx.db.select().from(accounts).where(eq(accounts.userId, userId))
		if (!account) throw refuse('not_found', errorDetail('entity.not_found', { entity: 'user' }))
		if (password.length === 0 || password.length > PASSWORD_MAX)
			throw refuse('invalid', errorDetail('account.password_wrong'))
		await this.limit('logins', `user:${account.id}`)
		if (!(await verifyPassword(password, account.passwordHash)))
			throw refuse('invalid', errorDetail('account.password_wrong'))
		return account
	}

	/** Whether new and changed addresses have to be confirmed right now. */
	private verificationOn(): boolean {
		const auth = this.auth
		return (
			this.ctx.config.emailVerification === 'required' &&
			auth.mailer()?.canSend() === true &&
			auth.publicOrigin() !== null
		)
	}

	/** Whether a forum user is held back until they confirm their address. */
	private mustVerify(userId: string | null): boolean {
		return userId !== null && this.unverified.has(userId) && this.verificationOn()
	}

	/** Mails a confirmation link for the account's current address; older links stop working. */
	private async sendVerification(
		account: Readonly<{ id: string; email: string; emailKey: string }>,
		locale: LocaleId = DEFAULT_LOCALE,
	): Promise<void> {
		const auth = this.auth
		const mail = auth.mailer()
		const origin = auth.publicOrigin()
		if (!mail?.canSend() || origin === null) return
		const token = randomToken()
		const expiresAt = new Date(Date.now() + VERIFY_HOURS * 3_600_000)
		await this.ctx.db.transaction(async (tx) => {
			await tx.delete(emailVerifications).where(lt(emailVerifications.expiresAt, new Date()))
			await tx.delete(emailVerifications).where(eq(emailVerifications.accountId, account.id))
			await tx.insert(emailVerifications).values({
				tokenHash: sha256(token),
				accountId: account.id,
				emailKey: account.emailKey,
				expiresAt,
			})
		})
		const copy = accountMailCopyFor(locale)
		const siteInfo = this.forum.site()
		const site = pickLocalizedFields(
			{ name: siteInfo.name, tagline: siteInfo.tagline, description: siteInfo.description },
			siteInfo.i18n,
			locale,
		).name
		const link = `${origin}${VERIFY_PAGE_PATH}?token=${token}`
		const sent = mail.sendTransactional({
			to: account.email,
			subject: copy.verifySubject(site),
			text: copy.verifyText(site, VERIFY_HOURS, link),
		})
		if (!sent) this.ctx.log.warn('verification mail was not queued')
	}

	/** Tells the owner about a change to their account, when Pluxum Mail can send. */
	private notice(
		to: string,
		locale: LocaleId,
		subjectOfSite: (site: string) => string,
		lines: readonly string[],
	): void {
		const mail = this.auth.mailer()
		if (!mail?.canSend()) return
		const copy = accountMailCopyFor(locale)
		const siteInfo = this.forum.site()
		const site = pickLocalizedFields(
			{ name: siteInfo.name, tagline: siteInfo.tagline, description: siteInfo.description },
			siteInfo.i18n,
			locale,
		).name
		const sent = mail.sendTransactional({
			to,
			subject: subjectOfSite(site),
			text: [...lines, '', copy.notYou].join('\n'),
		})
		if (!sent) this.ctx.log.warn('account notice mail was not queued')
	}

	private async signedIn(request: Request, userId: string, status: number): Promise<Response> {
		const refused = await this.forum.signInRefusal(userId)
		if (refused) throw new Refusal(FORUM_ERROR_HTTP_STATUS[refused.code], refused)
		const setCookie = await this.auth.openSession(userId, request.headers.get('user-agent'))
		return Response.json(
			{ userId },
			{ status, headers: { 'cache-control': 'no-store', 'set-cookie': setCookie } },
		)
	}

	/** Runs a flow and turns a refusal into the forum's JSON error. */
	private async respond(flow: () => Promise<Response>): Promise<Response> {
		try {
			return await flow()
		} catch (error) {
			if (error instanceof Refusal) {
				return Response.json(
					{ error: error.error },
					{ status: error.status, headers: { 'cache-control': 'no-store' } },
				)
			}
			this.ctx.log.error('account request failed', { error })
			return Response.json(
				{ error: failure('internal', 'server.internal') },
				{ status: 500, headers: { 'cache-control': 'no-store' } },
			)
		}
	}

	private sameOrigin(request: Request): void {
		if (!this.auth.allowsOrigin(request))
			throw refuse('forbidden', errorDetail('request.cross_site'))
	}

	private parse<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
		const parsed = schema.safeParse(raw)
		if (!parsed.success) throw refuse('invalid', errorDetail('request.invalid'))
		return parsed.data
	}

	private email(input: string): string {
		const email = normalizeEmail(input)
		if (email === null) throw refuse('invalid', errorDetail('account.email_invalid'))
		return email
	}

	private password(input: string): void {
		const min = this.ctx.config.passwordMin
		if (Array.from(input).length < min)
			throw refuse('invalid', errorDetail('account.password_short', { min }))
		if (input.length > PASSWORD_MAX)
			throw refuse('invalid', errorDetail('account.password_long', { max: PASSWORD_MAX }))
	}

	/**
	 * Counts a sign-in attempt. The tight limit is per address and email together, so guessing from
	 * elsewhere does not lock the owner out; the looser ones stop many emails from one address and
	 * one email from many addresses.
	 */
	private async limitLogin(emailKey: string, address: string): Promise<void> {
		await this.limitAddress('logins', address)
		await this.limit('logins', `${address}:${emailKey}`)
		await this.limit(
			'logins',
			`all:${emailKey}`,
			this.ctx.config.limits.loginsPerEmail * LOGINS_FROM_EVERYWHERE,
		)
	}

	/** A request that names no client address is not counted: everyone would share the limit. */
	private async limitAddress(bucket: 'logins' | 'resets', address: string): Promise<void> {
		if (address === 'unknown') return
		const { loginsPerAddress, resetsPerAddress } = this.ctx.config.limits
		await this.limit(
			bucket,
			`address:${address}`,
			bucket === 'logins' ? loginsPerAddress : resetsPerAddress,
		)
	}

	private async limit(
		bucket: 'logins' | 'signups' | 'resets',
		key: string,
		limit?: number,
	): Promise<void> {
		const limits = this.ctx.config.limits
		const usual = {
			logins: limits.loginsPerEmail,
			signups: limits.signupsPerAddress,
			resets: limits.resetsPerEmail,
		}
		const spec = {
			limit: limit ?? usual[bucket],
			windowMs: bucket === 'logins' ? 15 * 60_000 : 60 * 60_000,
		}
		const decision = await this.ctx.rates.consume(
			`${bucket}-${spec.limit}-per-${spec.windowMs}:${key}`,
			spec.limit,
			spec.windowMs,
		)
		if (decision.allowed) return
		const seconds = Math.max(1, Math.ceil(decision.retryAfterMs / 1000))
		throw refuse(
			'rate_limited',
			errorDetail('rate.limited', { bucket: bucket satisfies RateBucket, seconds }),
		)
	}
}

function accountDto(account: typeof accounts.$inferSelect): AccountDto {
	return {
		email: account.email,
		emailVerified: account.emailVerifiedAt !== null,
		createdAt: account.createdAt.toISOString(),
		passwordChangedAt: account.passwordChangedAt.toISOString(),
	}
}

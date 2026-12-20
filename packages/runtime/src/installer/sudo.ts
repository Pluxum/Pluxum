export const DEFAULT_SUDO_TTL_MS = 10 * 60 * 1000
export const DEFAULT_OIDC_AUTH_MAX_AGE_SECONDS = 60
export const DEFAULT_OIDC_CLOCK_SKEW_SECONDS = 30

export type SudoMethod = 'password' | 'passkey' | 'oidc'

export interface SudoStatus {
	readonly active: boolean
	readonly method?: SudoMethod
	readonly grantedAt?: number
	readonly expiresAt?: number
	readonly remainingMs: number
}

export interface SudoManagerOptions {
	/** Lifetime of a sudo grant in milliseconds. Defaults to 10 minutes (`600_000` ms). */
	readonly ttlMs?: number
}

interface SudoGrant {
	readonly method: SudoMethod
	readonly grantedAt: number
	readonly expiresAt: number
}

export class SudoRequiredError extends Error {
	readonly code = 'SUDO_REQUIRED' as const
	readonly status = 403
	readonly sessionId: string

	constructor(sessionId: string, message?: string) {
		super(message ?? 'Sudo re-authentication required for this operation')
		this.name = 'SudoRequiredError'
		this.sessionId = sessionId
	}
}

/**
 * Tracks short-lived sudo re-authentication grants (default 10 minutes) per
 * actor/session key for sensitive admin mutations such as installing, upgrading,
 * or uninstalling plugins and updating secrets.
 */
export class SudoManager {
	readonly #ttlMs: number
	readonly #grants = new Map<string, SudoGrant>()

	constructor(options: SudoManagerOptions = {}) {
		const ttlMs = options.ttlMs ?? DEFAULT_SUDO_TTL_MS
		if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
			throw new RangeError(`SudoManager ttlMs must be positive, got ${ttlMs}`)
		}
		this.#ttlMs = ttlMs
	}

	get ttlMs(): number {
		return this.#ttlMs
	}

	grant(sessionId: string, method: SudoMethod, now: number = Date.now()): SudoStatus {
		if (!sessionId.trim()) {
			throw new TypeError('sessionId must be a non-empty string')
		}
		const grantedAt = now
		const expiresAt = grantedAt + this.#ttlMs
		this.#grants.set(sessionId, { method, grantedAt, expiresAt })
		return {
			active: true,
			method,
			grantedAt,
			expiresAt,
			remainingMs: this.#ttlMs,
		}
	}

	status(sessionId: string, now: number = Date.now()): SudoStatus {
		const entry = this.#grants.get(sessionId)
		if (!entry) {
			return { active: false, remainingMs: 0 }
		}
		const remainingMs = entry.expiresAt - now
		if (remainingMs <= 0) {
			this.#grants.delete(sessionId)
			return { active: false, remainingMs: 0 }
		}
		return {
			active: true,
			method: entry.method,
			grantedAt: entry.grantedAt,
			expiresAt: entry.expiresAt,
			remainingMs,
		}
	}

	require(sessionId: string, now: number = Date.now()): SudoStatus {
		const current = this.status(sessionId, now)
		if (!current.active) {
			throw new SudoRequiredError(sessionId)
		}
		return current
	}

	revoke(sessionId: string): boolean {
		return this.#grants.delete(sessionId)
	}

	prune(now: number = Date.now()): number {
		let removed = 0
		for (const [sessionId, entry] of this.#grants) {
			if (now >= entry.expiresAt) {
				this.#grants.delete(sessionId)
				removed += 1
			}
		}
		return removed
	}
}

/**
 * Validates the `auth_time` claim (Unix epoch seconds) from an OIDC
 * `prompt=login` / `max_age=0` re-authentication response.
 */
export function isOidcAuthTimeFresh(
	authTimeSeconds: number | null | undefined,
	maxAgeSeconds: number = DEFAULT_OIDC_AUTH_MAX_AGE_SECONDS,
	nowMs: number = Date.now(),
	clockSkewSeconds: number = DEFAULT_OIDC_CLOCK_SKEW_SECONDS,
): boolean {
	if (
		typeof authTimeSeconds !== 'number' ||
		!Number.isFinite(authTimeSeconds) ||
		authTimeSeconds <= 0
	) {
		return false
	}
	if (!Number.isFinite(maxAgeSeconds) || maxAgeSeconds < 0) return false
	if (!Number.isFinite(nowMs)) return false
	if (!Number.isFinite(clockSkewSeconds) || clockSkewSeconds < 0) return false

	const nowSeconds = nowMs / 1000
	if (authTimeSeconds > nowSeconds + clockSkewSeconds) return false
	return nowSeconds - authTimeSeconds <= maxAgeSeconds
}

// Helpers for visitor-preference cookies shared across theme, locale, rail, focus and time zone.

/** Reads the value of `name` from a `Cookie` header or `document.cookie`, or null when absent. */
export function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
	if (cookieHeader === null || cookieHeader === undefined || cookieHeader === '') return null
	for (const part of cookieHeader.split(';')) {
		const separator = part.indexOf('=')
		if (separator > 0 && part.slice(0, separator).trim() === name) {
			return part.slice(separator + 1).trim()
		}
	}
	return null
}

/** Formats a one-year, site-wide SameSite=Lax cookie assignment. */
export function formatPreferenceCookie(name: string, value: string): string {
	return `${name}=${value}; Path=/; Max-Age=31536000; SameSite=Lax`
}

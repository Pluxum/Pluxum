export { loginHref } from '@pluxum/domain'

/** A same-origin path to return to; anything that could leave the origin becomes `/`. */
export function safeReturnTo(value: string | null): string {
	if (value === null || value.length > 512) return '/'
	// One leading slash only: `//host` and `/\host` are read by browsers as another origin.
	return /^\/(?![/\\])[\x21-\x7E]*$/.test(value) ? value : '/'
}

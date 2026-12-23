/**
 * Returns `true` when safe mode is enabled via `PLUXUM_SAFE_MODE`.
 * Accepts `'1'` or case-insensitive `'true'` after trimming whitespace.
 */
export function isSafeModeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	const raw = env.PLUXUM_SAFE_MODE?.trim().toLowerCase()
	return raw === '1' || raw === 'true'
}

/**
 * Returns `true` when safe mode is enabled via `PLUXUM_SAFE_MODE`.
 * Accepts `'1'` or case-insensitive `'true'` after trimming whitespace.
 */
export function isSafeModeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	const raw = env.PLUXUM_SAFE_MODE?.trim().toLowerCase()
	return raw === '1' || raw === 'true'
}

export interface SafeModeFilterResult<T> {
	readonly active: T[]
	readonly skipped: T[]
	readonly safeMode: boolean
}

/**
 * Partitions plugins for startup based on `PLUXUM_SAFE_MODE`.
 * When safe mode is enabled, built-in plugins (`source === 'builtin'` or `source === undefined`)
 * stay active and all external plugins are skipped.
 */
export function filterPluginsForSafeMode<T extends { readonly source?: string }>(
	plugins: readonly T[],
	env: NodeJS.ProcessEnv = process.env,
): SafeModeFilterResult<T> {
	const safeMode = isSafeModeEnabled(env)
	if (!safeMode) {
		return {
			active: [...plugins],
			skipped: [],
			safeMode: false,
		}
	}

	const active: T[] = []
	const skipped: T[] = []
	for (const plugin of plugins) {
		if (plugin.source === undefined || plugin.source === 'builtin') {
			active.push(plugin)
		} else {
			skipped.push(plugin)
		}
	}
	return { active, skipped, safeMode: true }
}

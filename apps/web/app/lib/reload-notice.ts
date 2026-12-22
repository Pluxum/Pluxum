// A page load that follows a plugin change (see `plugin-epoch.ts`) drops the message saying the
// change worked. The admin page stores it before it asks for new data and shows it once reloaded.

const STORAGE_KEY = 'pluxum:admin-plugin-notice'

export interface ReloadNotice {
	/** The plugin whose panel shows it; null for the notice above the list. */
	readonly pluginId: string | null
	readonly message: string
}

function isReloadNotice(value: unknown): value is ReloadNotice {
	if (typeof value !== 'object' || value === null) return false
	const pluginId: unknown = Reflect.get(value, 'pluginId')
	return (
		(pluginId === null || typeof pluginId === 'string') &&
		typeof Reflect.get(value, 'message') === 'string'
	)
}

/** Reads the stored notice and forgets it, so it is shown once. */
export function takeReloadNotice(): ReloadNotice | null {
	try {
		const raw = window.sessionStorage.getItem(STORAGE_KEY)
		if (raw === null) return null
		window.sessionStorage.removeItem(STORAGE_KEY)
		const value: unknown = JSON.parse(raw)
		return isReloadNotice(value) ? value : null
	} catch {
		return null
	}
}

/** Runs `refresh` with the notice stored; when the page is still there afterwards, forgets it. */
export async function keepNoticeAcrossReload(
	notice: ReloadNotice,
	refresh: () => Promise<void>,
): Promise<void> {
	try {
		window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(notice))
	} catch {
		// Storage may be blocked; the message is then lost on a reload, nothing else.
	}
	await refresh()
	takeReloadNotice()
}

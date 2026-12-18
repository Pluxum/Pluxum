// The interface languages. Shared by the host (its switcher, request language), plugins that keep a
// per-language setting (mail) and their settings pages, so the list lives in one place.

export const LOCALES = [
	// `label` is each language's own name and is never translated; `short` is what its button shows.
	{ id: 'zh-CN', label: '简体中文', short: '中' },
	{ id: 'en', label: 'English', short: 'EN' },
] as const

export type LocaleId = (typeof LOCALES)[number]['id']

export const DEFAULT_LOCALE: LocaleId = 'zh-CN'

export function isLocaleId(value: unknown): value is LocaleId {
	return LOCALES.some((locale) => locale.id === value)
}

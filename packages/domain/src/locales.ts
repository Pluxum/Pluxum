// The interface languages and content-i18n helpers. Shared by the host, plugins that keep
// per-language settings (mail, digest, push), and admin forms, so the registry lives in one place.

export type LocaleTier = 'core' | 'community'
export type LocaleDateStyle = 'ymd' | 'mdy'
export type LocaleDir = 'ltr' | 'rtl'

export interface LocaleDef {
	readonly id: string
	/** Each language's own name (never translated). */
	readonly label: string
	/** Compact button label for small language switchers. */
	readonly short: string
	/** BCP 47 tag passed to `Intl.*` formatters. */
	readonly intlTag: string
	/** Date component style for full timestamps. */
	readonly dateStyle: LocaleDateStyle
	/** Writing direction (reserved for future RTL locales). */
	readonly dir: LocaleDir
	/** `core` locales are strictly checked for 100% translation completeness in CI. */
	readonly tier: LocaleTier
	/** Ordered fallback locale IDs when a message or override is missing. */
	readonly fallbacks: readonly string[]
}

export const LOCALES = [
	{
		id: 'zh-CN',
		label: '简体中文',
		short: '中',
		intlTag: 'zh-CN',
		dateStyle: 'ymd',
		dir: 'ltr',
		tier: 'core',
		fallbacks: [],
	},
	{
		id: 'en',
		label: 'English',
		short: 'EN',
		intlTag: 'en-US',
		dateStyle: 'mdy',
		dir: 'ltr',
		tier: 'core',
		fallbacks: ['zh-CN'],
	},
] as const satisfies readonly LocaleDef[]

export type LocaleId = (typeof LOCALES)[number]['id']

export const DEFAULT_LOCALE: LocaleId = 'zh-CN'

// Derived tuple so Zod `z.enum(LOCALE_IDS)` works automatically as languages are added.
export const LOCALE_IDS: readonly [LocaleId, ...LocaleId[]] = [
	LOCALES[0].id,
	...LOCALES.slice(1).map((locale) => locale.id),
]

export const SECONDARY_LOCALES: readonly (typeof LOCALES)[number][] = LOCALES.filter(
	(locale) => locale.id !== DEFAULT_LOCALE,
)

export const CORE_LOCALES: readonly LocaleId[] = LOCALES.filter(
	(locale) => locale.tier === 'core',
).map((locale) => locale.id)

export function isLocaleId(value: unknown): value is LocaleId {
	return LOCALES.some((locale) => locale.id === value)
}

/** Registry metadata for `locale`, defaulting to `DEFAULT_LOCALE` when unknown. */
export function localeMeta(locale: string): (typeof LOCALES)[number] {
	return (
		LOCALES.find((entry) => entry.id === locale) ??
		LOCALES.find((entry) => entry.id === DEFAULT_LOCALE) ??
		LOCALES[0]
	)
}

/**
 * Deduplicated fallback chain for looking up translations:
 * exact locale -> primary subtag -> configured fallbacks -> `en` -> `DEFAULT_LOCALE`.
 */
export function localeFallbackChain(locale: string): readonly string[] {
	const chain: string[] = []
	const push = (tag: string) => {
		if (tag !== '' && !chain.includes(tag)) chain.push(tag)
	}
	push(locale)
	const primary = locale.split('-')[0] ?? ''
	if (primary !== '' && primary !== locale) push(primary)
	const meta = LOCALES.find((entry) => entry.id.toLowerCase() === locale.toLowerCase())
	if (meta !== undefined) {
		for (const fb of meta.fallbacks) push(fb)
	}
	if (locale !== DEFAULT_LOCALE) {
		push('en')
	}
	push(DEFAULT_LOCALE)
	return chain
}

const ZH_TRAD_TAGS = new Set(['zh-tw', 'zh-hk', 'zh-mo', 'zh-hant'])
const ZH_SIMP_TAGS = new Set(['zh-cn', 'zh-sg', 'zh-my', 'zh-hans'])

/**
 * Negotiates the best supported locale from an HTTP `Accept-Language` header, honoring `q`
 * quality weights, exact matches, script/region preference (so `zh-TW` does not get swallowed
 * by `zh-CN` when `zh-TW` is supported), and primary language subtag fallback.
 */
export function negotiateLocale(acceptLanguage: string): LocaleId | null
export function negotiateLocale<T extends string>(
	acceptLanguage: string,
	supported: readonly T[],
): T | null
export function negotiateLocale(
	acceptLanguage: string,
	supported: readonly string[] = LOCALE_IDS,
): string | null {
	if (acceptLanguage.trim() === '' || supported.length === 0) return null
	const candidates = acceptLanguage
		.split(',')
		.map((part, index) => {
			const [rawTag = '', ...params] = part.split(';')
			const tag = rawTag.trim().toLowerCase()
			let q = 1
			for (const param of params) {
				const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)
				if (match !== null) {
					const parsed = Number(match[1])
					q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0
				}
			}
			return { tag, q, index }
		})
		.filter((entry) => entry.tag !== '' && entry.tag !== '*' && entry.q > 0)
		.toSorted((a, b) => b.q - a.q || a.index - b.index)

	const byLower = new Map(supported.map((id) => [id.toLowerCase(), id]))
	for (const { tag } of candidates) {
		const exact = byLower.get(tag)
		if (exact !== undefined) return exact
		if (ZH_TRAD_TAGS.has(tag)) {
			const trad = ['zh-tw', 'zh-hk', 'zh-hant', 'zh-mo']
				.map((candidate) => byLower.get(candidate))
				.find((found) => found !== undefined)
			if (trad !== undefined) return trad
		}
		if (ZH_SIMP_TAGS.has(tag)) {
			const simp = ['zh-cn', 'zh-sg', 'zh-hans', 'zh-my']
				.map((candidate) => byLower.get(candidate))
				.find((found) => found !== undefined)
			if (simp !== undefined) return simp
		}
		const primary = tag.split('-')[0] ?? ''
		if (primary !== '') {
			const primaryMatch = supported.find(
				(id) => id.toLowerCase() === primary || id.toLowerCase().startsWith(`${primary}-`),
			)
			if (primaryMatch !== undefined) return primaryMatch
		}
	}
	return null
}

function readCookieValue(header: string | null, name: string): string | null {
	if (header === null || header === '') return null
	for (const part of header.split(';')) {
		const sep = part.indexOf('=')
		if (sep > 0 && part.slice(0, sep).trim() === name) {
			return part.slice(sep + 1).trim()
		}
	}
	return null
}

/** Resolves the visitor's locale from request headers (cookie -> Accept-Language -> default). */
export function localeFromHeaders(
	headers: Pick<Headers, 'get'>,
	cookieName = 'forum_locale',
): LocaleId {
	const value = readCookieValue(headers.get('cookie'), cookieName)
	if (isLocaleId(value)) return value
	return negotiateLocale(headers.get('accept-language') ?? '') ?? DEFAULT_LOCALE
}

// ── Content i18n primitives ──────────────────────────────────────────────────────────────────

export const LOCALE_KEY_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/
const MAX_LOCALE_KEYS = 32

/** Per-locale plain strings (e.g. `{ en: 'General', ja: '総合' }`). */
export type LocalizedStrings = Readonly<Record<string, string>>

/** Per-locale partial field overrides for configurable entities (categories, roles, site). */
export type LocalizedMap<T extends Readonly<Record<string, string>>> = Readonly<
	Record<string, Readonly<Partial<T>>>
>

export type CategoryI18n = LocalizedMap<{ name: string; description: string }>
export type RoleI18n = LocalizedMap<{ name: string; description: string }>
export type SiteI18n = LocalizedMap<{ name: string; tagline: string; description: string }>

export function isLocalizedStrings(value: unknown): value is LocalizedStrings {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	return Object.entries(value).every(
		([key, entry]) => LOCALE_KEY_RE.test(key) && typeof entry === 'string',
	)
}

export function isLocalizedMap(value: unknown): value is LocalizedMap<Record<string, string>> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	return Object.entries(value).every(
		([key, entry]) =>
			LOCALE_KEY_RE.test(key) &&
			typeof entry === 'object' &&
			entry !== null &&
			!Array.isArray(entry) &&
			Object.values(entry).every((field) => typeof field === 'string'),
	)
}

/** Returns non-empty trimmed string for `locale` along its fallback chain, or `fallback`. */
export function pickLocalizedString(
	map: LocalizedStrings | undefined,
	locale: string,
	fallback?: string,
): string | undefined {
	if (map === undefined) return fallback
	if (fallback !== undefined && locale === DEFAULT_LOCALE) {
		const own = map[DEFAULT_LOCALE]?.trim()
		return own !== undefined && own !== '' ? own : fallback
	}
	for (const candidate of localeFallbackChain(locale)) {
		if (fallback !== undefined && candidate === DEFAULT_LOCALE) {
			const own = map[DEFAULT_LOCALE]?.trim()
			return own !== undefined && own !== '' ? own : fallback
		}
		const value = map[candidate]?.trim()
		if (value !== undefined && value !== '') return value
	}
	if (fallback !== undefined) return fallback
	return Object.values(map)
		.find((value) => value.trim() !== '')
		?.trim()
}

/**
 * Projects localized overrides from `i18n` onto `base` for `locale`.
 * Never replaces `DEFAULT_LOCALE` text with a secondary locale override (stops before `DEFAULT_LOCALE`
 * since `base` already holds the default-locale copy).
 */
export function pickLocalizedFields<K extends string>(
	base: Readonly<Record<K, string>>,
	i18n: LocalizedMap<Readonly<Record<K, string>>> | undefined,
	locale: string,
): Readonly<Record<K, string>> {
	if (i18n === undefined) return base
	if (locale === DEFAULT_LOCALE) {
		const own = i18n[DEFAULT_LOCALE]
		if (own === undefined) return base
		let changed = false
		const out: Record<K, string> = { ...base }
		for (const key in base) {
			if (!Object.hasOwn(base, key)) continue
			const override = own[key]?.trim()
			if (override !== undefined && override !== '' && override !== base[key]) {
				out[key] = override
				changed = true
			}
		}
		return changed ? out : base
	}
	const chain = localeFallbackChain(locale)
	const stopAt = chain.indexOf(DEFAULT_LOCALE)
	const candidates = stopAt === -1 ? chain : chain.slice(0, stopAt)
	let changed = false
	const out: Record<K, string> = { ...base }
	for (const key in base) {
		if (!Object.hasOwn(base, key)) continue
		for (const candidate of candidates) {
			const override = i18n[candidate]?.[key]?.trim()
			if (override !== undefined && override !== '') {
				if (override !== base[key]) {
					out[key] = override
					changed = true
				}
				break
			}
		}
	}
	return changed ? out : base
}

/**
 * A category as a reader of `locale` sees it: its name and description swapped for the
 * translations. For display only, never for what an admin form saves back.
 */
export function localizedCategory<
	T extends Readonly<{ name: string; description?: string; i18n?: CategoryI18n }>,
>(category: T, locale: string): T {
	const base = { name: category.name, description: category.description ?? '' }
	const shown = pickLocalizedFields(base, category.i18n, locale)
	if (shown === base) return category
	return {
		...category,
		name: shown.name,
		...(category.description === undefined ? {} : { description: shown.description }),
	}
}

/** Validates and normalizes a per-locale string map; omits empty values and returns null on invalid input. */
export function sanitizeLocalizedStrings(input: unknown, maxLen: number): LocalizedStrings | null {
	if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
	const entries = Object.entries(input)
	if (entries.length > MAX_LOCALE_KEYS) return null
	const out: Record<string, string> = {}
	for (const [key, raw] of entries) {
		if (!LOCALE_KEY_RE.test(key) || typeof raw !== 'string') return null
		const trimmed = raw.trim().replaceAll(/\s+/g, ' ')
		if (trimmed === '') continue
		if (/\p{Cc}/u.test(trimmed)) return null
		if (Array.from(trimmed).length > maxLen) return null
		out[key] = trimmed
	}
	return out
}

/** Removes empty locale buckets from a `LocalizedStrings` map, returning undefined when empty. */
export function pruneLocalizedStrings(
	map: LocalizedStrings | undefined,
): LocalizedStrings | undefined {
	if (map === undefined) return undefined
	const out: Record<string, string> = {}
	for (const [key, raw] of Object.entries(map)) {
		const trimmed = raw.trim()
		if (trimmed !== '') out[key] = trimmed
	}
	return Object.keys(out).length > 0 ? out : undefined
}

/** Removes empty fields and locale buckets from a `LocalizedMap`, returning undefined when empty. */
export function pruneLocalizedMap<K extends string>(
	map: LocalizedMap<Readonly<Record<K, string>>> | undefined,
): LocalizedMap<Readonly<Record<K, string>>> | undefined {
	if (map === undefined) return undefined
	const out: Record<string, Partial<Record<K, string>>> = {}
	for (const [locale, fields] of Object.entries(map)) {
		const cleaned: Partial<Record<K, string>> = {}
		let any = false
		for (const key in fields) {
			if (!Object.hasOwn(fields, key)) continue
			const raw = fields[key]
			if (typeof raw === 'string' && raw.trim() !== '') {
				cleaned[key] = raw.trim()
				any = true
			}
		}
		if (any) out[locale] = cleaned
	}
	return Object.keys(out).length > 0 ? out : undefined
}

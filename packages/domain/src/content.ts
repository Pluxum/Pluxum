import { errorDetail, type ErrorDetail, type FieldName } from './errors.ts'
import { hideSpoilersInSource } from './spoilers.ts'

export const LIMITS = Object.freeze({
	categoryNameMax: 40,
	categoryDescriptionMax: 200,
	slugMax: 48,
	threadSlugMax: 48,
	threadSlugMaxWords: 6,
	threadNumberStart: 1001,
	threadTitleMax: 120,
	postBodyMax: 20_000,
	/** Default length limit of a note's body; Pluxum Core's config may change it. */
	noteBodyMax: 500,
	displayNameMax: 40,
	handleMin: 2,
	handleMax: 24,
	searchQueryMax: 120,
	pageSizeDefault: 20,
	pageSizeMax: 50,
})

/** `reason` is the Chinese text of `error`, which carries the key a client words in its language. */
export type Validated<T> =
	| Readonly<{ ok: true; value: T }>
	| Readonly<{ ok: false; reason: string; error: ErrorDetail }>

const valid = <T>(value: T): Validated<T> => ({ ok: true, value })
const invalid = (error: ErrorDetail): Validated<never> => ({
	ok: false,
	reason: error.message,
	error,
})

/** Length as users count it for the limits: Unicode code points, not UTF-16 units. */
function codePoints(value: string): number {
	return Array.from(value).length
}

/** Characters that reorder the text around them, so a name or title could pose as another. */
const BIDI_CONTROL = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u
/** Characters without ink: format controls, fillers and blank letters. Emoji keep their joiners. */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\s]/gu

/** Whether anything would show on the page. */
function isVisible(value: string): boolean {
	return value.replaceAll(INVISIBLE, '') !== ''
}

/**
 * Single-line text: trimmed, inner whitespace collapsed; control and direction-changing characters
 * are rejected, and text nobody could see counts as empty.
 */
function singleLine(input: string, field: FieldName, max: number): Validated<string> {
	if (typeof input !== 'string') return invalid(errorDetail('field.not_text', { field }))
	const value = input.trim().replaceAll(/\s+/g, ' ')
	if (!isVisible(value)) return invalid(errorDetail('field.empty', { field }))
	if (/\p{Cc}/u.test(value) || BIDI_CONTROL.test(value))
		return invalid(errorDetail('field.bad_chars', { field }))
	if (codePoints(value) > max) return invalid(errorDetail('field.too_long', { field, max }))
	return valid(value)
}

export function validateThreadTitle(input: string): Validated<string> {
	return singleLine(input, 'title', LIMITS.threadTitleMax)
}

export function validateCategoryName(input: string): Validated<string> {
	return singleLine(input, 'category_name', LIMITS.categoryNameMax)
}

export function validateDisplayName(input: string): Validated<string> {
	return singleLine(input, 'display_name', LIMITS.displayNameMax)
}

export function validateSearchQuery(input: string): Validated<string> {
	return singleLine(input, 'search_query', LIMITS.searchQueryMax)
}

export function validateCategoryDescription(input: string): Validated<string> {
	if (typeof input !== 'string')
		return invalid(errorDetail('field.not_text', { field: 'category_description' }))
	const value = input.trim().replaceAll(/\s+/g, ' ')
	if (codePoints(value) > LIMITS.categoryDescriptionMax) {
		return invalid(
			errorDetail('field.too_long', {
				field: 'category_description',
				max: LIMITS.categoryDescriptionMax,
			}),
		)
	}
	return valid(value)
}

/**
 * Post source text: line endings normalized, outer blank lines dropped, NUL rejected. `max`
 * (code points) defaults to the limit of an ordinary post; notes pass their own.
 */
export function validatePostBody(
	input: string,
	max: number = LIMITS.postBodyMax,
): Validated<string> {
	if (typeof input !== 'string') return invalid(errorDetail('field.not_text', { field: 'content' }))
	const value = input
		.replaceAll(/\r\n?/g, '\n')
		.replace(/^(?:[ \t]*\n)+/, '')
		.trimEnd()
	if (!isVisible(value)) return invalid(errorDetail('field.empty', { field: 'content' }))
	if (value.includes('\0')) return invalid(errorDetail('field.bad_chars', { field: 'content' }))
	const limit = Math.min(max, LIMITS.postBodyMax)
	if (codePoints(value) > limit)
		return invalid(errorDetail('field.too_long', { field: 'content', max: limit }))
	return valid(value)
}

/** Body length as the limits count it (Unicode code points). */
export function bodyLength(input: string): number {
	return codePoints(input)
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function validateSlug(input: string): Validated<string> {
	if (typeof input !== 'string' || !SLUG.test(input)) {
		return invalid(errorDetail('slug.format'))
	}
	if (input.length > LIMITS.slugMax)
		return invalid(errorDetail('field.too_long', { field: 'slug', max: LIMITS.slugMax }))
	return valid(input)
}

function stripAccentsLower(input: string, nfkc = false): string {
	const stripped = input.normalize('NFKD').replaceAll(/\p{M}/gu, '')
	return (nfkc ? stripped.normalize('NFKC') : stripped).toLowerCase()
}

/**
 * Best-effort ASCII slug from a name. Returns an empty string when nothing usable remains (for
 * example a name written entirely in Chinese); callers then ask for an explicit slug.
 */
export function slugify(input: string): string {
	return stripAccentsLower(input)
		.replaceAll(/[^a-z0-9]+/g, '-')
		.replaceAll(/^-+|-+$/g, '')
		.slice(0, LIMITS.slugMax)
		.replace(/-+$/, '')
}

/**
 * Extracts a concise ASCII slug from a thread title (at most `threadSlugMaxWords` words and
 * `threadSlugMax` characters, cut on word boundaries). Returns `""` when the title has no ASCII
 * letters or digits, so pure-CJK titles produce clean `/t/1001` URLs without percent-encoding.
 */
export function slugifyAsciiTitle(input: string): string {
	if (typeof input !== 'string') return ''
	const words = stripAccentsLower(input, true).match(/[a-z0-9]+/g) ?? []
	if (words.length === 0) return ''
	const picked: string[] = []
	let length = 0
	for (const word of words.slice(0, LIMITS.threadSlugMaxWords)) {
		if (picked.length === 0) {
			picked.push(word.slice(0, LIMITS.threadSlugMax))
			length = picked[0].length
			continue
		}
		if (length + 1 + word.length > LIMITS.threadSlugMax) break
		picked.push(word)
		length += 1 + word.length
	}
	return picked.join('-')
}

/** Canonical URL segment for a thread: `1001` or `1001-ascii-slug`. */
export function formatThreadRef(number: number, slug: string): string {
	return slug === '' ? String(number) : `${number}-${slug}`
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const THREAD_REF = /^([1-9]\d{0,8})(?:-([a-z0-9]+(?:-[a-z0-9]+)*))?$/
const FLOOR_NUMBER = /^[1-9]\d{0,6}$/
const HANDLE = /^[a-z](?:[a-z0-9]|[-_](?=[a-z0-9]))+$/

/** Entity IDs are UUIDs; anything else cannot exist and is treated as not found. */
export function isEntityId(value: unknown): value is string {
	return typeof value === 'string' && UUID.test(value)
}

export type ParsedThreadRef =
	| Readonly<{ kind: 'id'; id: string }>
	| Readonly<{ kind: 'number'; number: number; slug: string }>

/**
 * Parses a thread URL segment (`1001`, `1001-hello-world`, or a legacy 36-char UUID).
 * UUIDs are checked first so a UUID whose first 8 hex digits are all decimal is never misread as
 * a thread number.
 */
export function parseThreadRef(raw: unknown): ParsedThreadRef | null {
	if (isEntityId(raw)) return { kind: 'id', id: raw }
	if (typeof raw !== 'string') return null
	const match = THREAD_REF.exec(raw)
	if (!match) return null
	const number = Number(match[1])
	if (!Number.isSafeInteger(number) || number < 1) return null
	return { kind: 'number', number, slug: match[2] ?? '' }
}

/** Parses a 1-based post floor number from a URL segment. */
export function parseFloorNumber(raw: unknown): number | null {
	if (typeof raw !== 'string' || !FLOOR_NUMBER.test(raw)) return null
	const floor = Number(raw)
	return Number.isSafeInteger(floor) && floor >= 1 ? floor : null
}

export function validateHandle(input: string): Validated<string> {
	if (typeof input !== 'string') return invalid(errorDetail('field.not_text', { field: 'handle' }))
	const value = input.trim().toLowerCase()
	if (value.length < LIMITS.handleMin) {
		return invalid(errorDetail('handle.too_short', { min: LIMITS.handleMin }))
	}
	if (value.length > LIMITS.handleMax) {
		return invalid(errorDetail('field.too_long', { field: 'handle', max: LIMITS.handleMax }))
	}
	if (!HANDLE.test(value)) {
		return invalid(errorDetail('handle.format'))
	}
	return valid(value)
}

/**
 * Derives a candidate ASCII handle stem from an OIDC username or display name. Returns `""` when
 * no usable ASCII stem can be formed; callers then fall back to `u<number>`.
 */
export function deriveHandleBase(input: string): string {
	if (typeof input !== 'string') return ''
	let cleaned = stripAccentsLower(input, true)
		.replaceAll(/[^a-z0-9]+/g, '-')
		.replaceAll(/^-+|-+$/g, '')
	if (!cleaned) return ''
	if (!/^[a-z]/.test(cleaned)) cleaned = `u-${cleaned}`
	cleaned = cleaned.slice(0, 16).replaceAll(/-+$/g, '')
	return HANDLE.test(cleaned) ? cleaned : ''
}

export type ParsedUserRef =
	| Readonly<{ kind: 'id'; id: string }>
	| Readonly<{ kind: 'handle'; handle: string }>

/** Parses a user URL segment: a legacy 36-char UUID or a normalized user handle. */
export function parseUserRef(raw: unknown): ParsedUserRef | null {
	if (isEntityId(raw)) return { kind: 'id', id: raw }
	if (typeof raw !== 'string') return null
	const checked = validateHandle(raw)
	return checked.ok ? { kind: 'handle', handle: checked.value } : null
}

export type PageRequest = Readonly<{ page?: number; pageSize?: number }>

/** Clamps untrusted paging input to a 1-based page and a bounded page size. */
export function normalizePage(input: PageRequest = {}): { page: number; pageSize: number } {
	const page = Number.isSafeInteger(input.page) && input.page! >= 1 ? input.page! : 1
	const requested = Number.isSafeInteger(input.pageSize) ? input.pageSize! : LIMITS.pageSizeDefault
	return { page, pageSize: Math.min(Math.max(requested, 1), LIMITS.pageSizeMax) }
}

/** Narrows an unknown value to a non-null plain-object record. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
}

/** Escapes HTML special characters for safe interpolation into text nodes and attributes. */
export function escapeHtml(value: string): string {
	return value.replaceAll(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch)
}

export const EMAIL_MAX = 254
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/u

/** A trimmed address with the domain lower-cased, or null when it does not look deliverable. */
export function normalizeEmail(input: string): string | null {
	const value = input.trim()
	if (value.length === 0 || value.length > EMAIL_MAX || !EMAIL_RE.test(value)) return null
	const at = value.lastIndexOf('@')
	return `${value.slice(0, at)}@${value.slice(at + 1).toLowerCase()}`
}

/** Parses an unsigned integer query parameter string. */
export function parseQueryInt(raw: string | undefined): number | undefined {
	if (!raw || !/^\d+$/.test(raw)) return undefined
	const value = Number(raw)
	return Number.isSafeInteger(value) ? value : undefined
}

/** Collapses whitespace and truncates by Unicode code points. */
export function plainExcerpt(source: string, max: number, ellipsis = '…'): string {
	const cleaned = source.replaceAll(/\s+/g, ' ').trim()
	const chars = Array.from(cleaned)
	return chars.length <= max ? cleaned : `${chars.slice(0, max).join('')}${ellipsis}`
}

/** Strips spoilers and common Markdown punctuation, then truncates to `max` code points. */
export function markdownExcerpt(source: string, max: number): string {
	const text = hideSpoilersInSource(source)
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/[*_~`>#]+/g, ' ')
	return plainExcerpt(text, max)
}

export type RasterImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

const bytesMatch = (bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean =>
	bytes.byteLength >= offset + prefix.length &&
	prefix.every((value, index) => bytes[offset + index] === value)

/** Inspects magic bytes so disguised HTML/SVG/scripts cannot pass as raster images. */
export function sniffRasterImage(bytes: Uint8Array): RasterImageType | null {
	if (bytesMatch(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
	if (bytesMatch(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
	if (
		bytesMatch(bytes, [0x47, 0x49, 0x46, 0x38]) &&
		bytes.byteLength >= 6 &&
		(bytes[4] === 0x37 || bytes[4] === 0x39) &&
		bytes[5] === 0x61
	) {
		return 'image/gif'
	}
	if (
		bytesMatch(bytes, [0x52, 0x49, 0x46, 0x46]) &&
		bytesMatch(bytes, [0x57, 0x45, 0x42, 0x50], 8)
	) {
		return 'image/webp'
	}
	return null
}

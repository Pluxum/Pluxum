import { Jieba } from '@node-rs/jieba'
import { dict } from '@node-rs/jieba/dict.js'

const HTML_ESCAPES: Readonly<Record<string, string>> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
}

export function escapeHtml(text: string): string {
	return text.replaceAll(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch)
}

const CUSTOM_WORD_FREQ = 100_000
const CUSTOM_WORD_TAG = 'nz'
const DEFAULT_SNIPPET_CHARS = 160
const SNIPPET_LEADING_CHARS = 36

const BLOCK_HTML_TAG =
	/<\/?(?:address|article|aside|blockquote|br|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)\b[^<>\n]{0,2000}>/giu
const INLINE_HTML_TAG = /<\/?[A-Za-z][^<>\n]{0,2000}>/gu

const HTML_ENTITIES: Readonly<Record<string, string>> = {
	'&nbsp;': ' ',
	'&amp;': '&',
	'&lt;': '<',
	'&gt;': '>',
	'&quot;': '"',
	'&#39;': "'",
	'&#x27;': "'",
}

function decodeEntities(text: string): string {
	return text.replaceAll(
		/&(?:nbsp|amp|lt|gt|quot|#39|#x27);/giu,
		(entity) => HTML_ENTITIES[entity.toLowerCase()] ?? entity,
	)
}

/**
 * Strips Markdown formatting and HTML tags from post or title text while keeping readable prose
 * and code identifiers intact for indexing and excerpt display.
 */
export function stripMarkup(source: string): string {
	if (!source) return ''
	const codeSpans: string[] = []
	const stashCode = (code: string): string => {
		const index = codeSpans.length
		codeSpans.push(code)
		return `\uE000CODE${index}\uE001`
	}

	let text = source.replaceAll('\0', '').replaceAll(/\r\n?/g, '\n')

	// Keep code block and inline code contents verbatim while removing fence/backtick delimiters.
	text = text.replaceAll(/```[^\n]*\n([\s\S]*?)```/g, (_, body: string) => ` ${stashCode(body)} `)
	text = text.replaceAll(/~~~[^\n]*\n([\s\S]*?)~~~/g, (_, body: string) => ` ${stashCode(body)} `)
	text = text.replaceAll(/`([^`\n]+)`/g, (_, body: string) => stashCode(body))

	// Drop non-content script/style blocks and HTML comments before stripping remaining tags.
	text = text.replaceAll(/<!--[\s\S]*?-->/g, ' ')
	text = text.replaceAll(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, ' ')

	// Markdown images keep their alt text (never raw attachment/external URLs); links keep label text.
	text = stripMarkdownLinks(text)

	// Block HTML tags separate words; inline tags unwrap in place so CJK runs do not gain stray spaces.
	text = text.replaceAll(BLOCK_HTML_TAG, ' ')
	text = text.replaceAll(INLINE_HTML_TAG, '')
	text = decodeEntities(text)

	// GFM tables: the cell text stays, the pipes and the `| --- |` delimiter row go.
	text = stripTables(text)

	// Block-level Markdown markers (line-by-line so repeated newlines/spaces stay linear).
	text = stripBlockMarkers(text)

	// Inline emphasis / strikethrough markers; preserve underscores inside identifiers (`ts_rank_cd`).
	text = stripInlineDelim(text, '**')
	text = stripInlineDelim(text, '__')
	text = stripInlineDelim(text, '~~')
	text = stripInlineDelim(text, '*')
	text = stripInlineUnderscore(text)

	// Restore stashed code spans and collapse whitespace.
	text = text.replaceAll(/\uE000CODE(\d+)\uE001/g, (_, rawIndex: string) => {
		const index = Number(rawIndex)
		return codeSpans[index] ?? ''
	})

	return text.replaceAll(/\s+/g, ' ').trim()
}

/**
 * Linear-time Markdown link/image stripper: avoids quadratic regex backtracking on repeated `[`.
 * Images keep their alt text padded with spaces; links keep their label text.
 */
function stripMarkdownLinks(text: string): string {
	if (!text.includes('](')) return text
	let out = ''
	let cursor = 0
	const len = text.length
	while (cursor < len) {
		const mid = text.indexOf('](', cursor)
		if (mid === -1) {
			out += text.slice(cursor)
			break
		}
		const nlBefore = text.lastIndexOf('\n', mid)
		const lineStart = nlBefore >= cursor ? nlBefore + 1 : cursor
		const open = text.lastIndexOf('[', mid - 1)
		if (open < lineStart) {
			out += text.slice(cursor, mid + 2)
			cursor = mid + 2
			continue
		}
		const close = text.indexOf(')', mid + 2)
		const nlAfter = text.indexOf('\n', mid + 2)
		if (close === -1 || close === mid + 2 || (nlAfter !== -1 && nlAfter < close)) {
			out += text.slice(cursor, mid + 2)
			cursor = mid + 2
			continue
		}
		const isImage = open > cursor && text[open - 1] === '!'
		const label = text.slice(open + 1, mid)
		if (isImage) {
			out += `${text.slice(cursor, open - 1)} ${label} `
			cursor = close + 1
		} else if (label.length > 0) {
			out += `${text.slice(cursor, open)}${label}`
			cursor = close + 1
		} else {
			out += text.slice(cursor, mid + 2)
			cursor = mid + 2
		}
	}
	return out
}

function isHorizontalRule(line: string): boolean {
	let markerCount = 0
	for (let i = 0; i < line.length; i++) {
		const ch = line[i]
		if (ch === '-' || ch === '*' || ch === '_') {
			markerCount++
		} else if (ch !== ' ' && ch !== '\t') {
			return false
		}
	}
	return markerCount >= 3
}

const HEADING_MARKER = /^[^\S\n]*#{1,6}[^\S\n]+/
const BLOCKQUOTE_MARKER = /^[^\S\n]*(?:>[^\S\n]*)+/
const LIST_MARKER = /^[^\S\n]*(?:[-*+]|\d+\.)[^\S\n]+(?:\[[ xX]\][^\S\n]+)?/

function stripBlockMarkers(text: string): string {
	const lines = text.split('\n')
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i] ?? ''
		if (raw.length === 0) continue
		if (isHorizontalRule(raw)) {
			lines[i] = ' '
			continue
		}
		let line = raw
		line = line.replace(HEADING_MARKER, '')
		line = line.replace(BLOCKQUOTE_MARKER, '')
		line = line.replace(LIST_MARKER, '')
		lines[i] = line
	}
	return lines.join('\n')
}

/** Linear-time inline delimiter stripper for `**`, `__`, `~~`, `*` (never crosses newlines). */
function stripInlineDelim(text: string, delim: string): string {
	if (!text.includes(delim)) return text
	const dlen = delim.length
	const firstChar = delim[0]!
	let out = ''
	let cursor = 0
	while (cursor < text.length) {
		const open = text.indexOf(delim, cursor)
		if (open === -1) {
			out += text.slice(cursor)
			break
		}
		const contentStart = open + dlen
		const nl = text.indexOf('\n', contentStart)
		const close = text.indexOf(delim, contentStart)
		if (close === -1 || close === contentStart || (nl !== -1 && nl < close)) {
			out += text.slice(cursor, contentStart)
			cursor = contentStart
			continue
		}
		// Reject content containing single delim char (e.g. `*` inside `*a*`).
		if (dlen === 1 && text.indexOf(firstChar, contentStart) !== close) {
			out += text.slice(cursor, contentStart)
			cursor = contentStart
			continue
		}
		out += text.slice(cursor, open) + text.slice(contentStart, close)
		cursor = close + dlen
	}
	return out
}

const IDENT_CHAR = /[\p{L}\p{N}_]/u

function stripInlineUnderscore(text: string): string {
	if (!text.includes('_')) return text
	let out = ''
	let cursor = 0
	while (cursor < text.length) {
		const open = text.indexOf('_', cursor)
		if (open === -1) {
			out += text.slice(cursor)
			break
		}
		const prev = open > 0 ? text[open - 1]! : ''
		if (prev !== '' && IDENT_CHAR.test(prev)) {
			out += text.slice(cursor, open + 1)
			cursor = open + 1
			continue
		}
		const close = text.indexOf('_', open + 1)
		const nl = text.indexOf('\n', open + 1)
		if (close === -1 || close === open + 1 || (nl !== -1 && nl < close)) {
			out += text.slice(cursor, open + 1)
			cursor = open + 1
			continue
		}
		const next = close + 1 < text.length ? text[close + 1]! : ''
		if (next !== '' && IDENT_CHAR.test(next)) {
			out += text.slice(cursor, open + 1)
			cursor = open + 1
			continue
		}
		out += text.slice(cursor, open) + text.slice(open + 1, close)
		cursor = close + 1
	}
	return out
}

/** A GFM table's delimiter row: `| --- | :-: |`, at least one cell, pipes optional at the ends. */
function isTableDelimiter(line: string): boolean {
	if (!line.includes('-')) return false
	const trimmed = line.trim()
	if (trimmed.length === 0) return false
	const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '')
	const cells = inner.split('|')
	if (cells.length === 0) return false
	for (const cell of cells) {
		const c = cell.trim()
		if (c.length === 0) return false
		let start = 0
		let end = c.length
		if (c[start] === ':') start++
		if (end > start && c[end - 1] === ':') end--
		if (end <= start) return false
		for (let i = start; i < end; i++) {
			if (c[i] !== '-') return false
		}
	}
	return true
}

/**
 * Replaces each GFM table (a header row, its delimiter row and the rows after it up to a blank
 * line) by its cells separated with spaces. An escaped `\|` is a literal pipe inside a cell.
 */
function stripTables(text: string): string {
	const lines = text.split('\n')
	const out: string[] = []
	for (let index = 0; index < lines.length; index++) {
		const header = lines[index] ?? ''
		const delimiter = lines[index + 1]
		if (delimiter === undefined || !header.includes('|') || !isTableDelimiter(delimiter)) {
			out.push(header)
			continue
		}
		out.push(tableCells(header))
		index += 2
		while (
			index < lines.length &&
			(lines[index] ?? '').includes('|') &&
			(lines[index] ?? '').trim() !== ''
		) {
			out.push(tableCells(lines[index] ?? ''))
			index++
		}
		index--
	}
	return out.join('\n')
}

function tableCells(row: string): string {
	return row
		.replaceAll('\\|', '\uE002')
		.trim()
		.replace(/^\|/, '')
		.replace(/\|$/, '')
		.split('|')
		.map((cell) => cell.trim())
		.filter((cell) => cell !== '')
		.join(' ')
		.replaceAll('\uE002', '|')
}

/** Normalizes text for segmentation: NFKC folds full-width ASCII, and ASCII letters become lowercase. */
export function normalizeForSearch(plainText: string): string {
	return plainText.normalize('NFKC').toLowerCase()
}

function cleanSegmentToken(raw: string): string {
	const trimmed = raw.trim()
	if (!trimmed || !/[\p{L}\p{N}]/u.test(trimmed)) return ''
	const stripped = trimmed.replaceAll(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
	return /[\p{L}\p{N}]/u.test(stripped) ? stripped : ''
}

function filterTokens(rawTokens: readonly string[]): string[] {
	const out: string[] = []
	for (const raw of rawTokens) {
		const clean = cleanSegmentToken(raw)
		if (clean) out.push(clean)
	}
	return out
}

function formatDictLine(
	word: string,
	freq = CUSTOM_WORD_FREQ,
	tag = CUSTOM_WORD_TAG,
): string | null {
	const normalized = normalizeForSearch(word).replaceAll(/\s+/g, '')
	if (!normalized || !/[\p{L}\p{N}]/u.test(normalized)) return null
	return `${normalized} ${freq} ${tag}`
}

export type SearchTokenizer = Readonly<{
	/** Search-mode segmentation (`cutForSearch(text, true)`) joined by spaces for `to_tsvector`. */
	tokenizeForIndex: (plainText: string) => string
	/** Precise-mode segmentation (`cut(query, true)`) deduplicated for `plainto_tsquery` & snippets. */
	tokenizeForQuery: (rawQuery: string) => string[]
}>

/** Creates an isolated Jieba tokenizer with optional custom domain words. */
export function createSearchTokenizer(customWords: readonly string[] = []): SearchTokenizer {
	const jieba = Jieba.withDict(dict)
	const encoder = new TextEncoder()

	if (customWords.length > 0) {
		const lines: string[] = []
		for (const word of customWords) {
			const line = formatDictLine(word)
			if (line) lines.push(line)
		}
		if (lines.length > 0) {
			jieba.loadDict(encoder.encode(`${lines.join('\n')}\n`))
		}
	}

	return {
		tokenizeForIndex(plainText: string): string {
			const normalized = normalizeForSearch(plainText)
			if (!normalized) return ''
			return filterTokens(jieba.cutForSearch(normalized, true)).join(' ')
		},
		tokenizeForQuery(rawQuery: string): string[] {
			const normalized = normalizeForSearch(stripMarkup(rawQuery))
			if (!normalized) return []
			const seen = new Set<string>()
			const unique: string[] = []
			for (const token of filterTokens(jieba.cut(normalized, true))) {
				if (!seen.has(token)) {
					seen.add(token)
					unique.push(token)
				}
			}
			return unique
		},
	}
}

function escapeRegExp(literal: string): string {
	return literal.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Builds a bounded HTML excerpt from `plainBody` with matched `queryTerms` wrapped in `<mark>`.
 * All non-tag text is HTML-escaped so raw markup in a post body can never execute.
 */
export function buildSnippetHtml(
	plainBody: string,
	queryTerms: readonly string[],
	maxChars = DEFAULT_SNIPPET_CHARS,
): string {
	const clean = plainBody.trim()
	if (!clean) return ''

	const terms = [...new Set(queryTerms.map((term) => term.trim()).filter(Boolean))].toSorted(
		(a, b) => Array.from(b).length - Array.from(a).length,
	)
	const pattern =
		terms.length > 0 ? new RegExp(terms.map(escapeRegExp).join('|'), 'giu') : undefined

	const codePoints = Array.from(clean)
	let windowText = clean
	let prefix = ''
	let suffix = ''

	if (codePoints.length > maxChars) {
		let startCp = 0
		if (pattern !== undefined) {
			pattern.lastIndex = 0
			const firstMatch = pattern.exec(clean)
			if (firstMatch !== null) {
				const matchCp = Array.from(clean.slice(0, firstMatch.index)).length
				startCp = Math.max(
					0,
					Math.min(matchCp - SNIPPET_LEADING_CHARS, codePoints.length - maxChars),
				)
			}
		}
		const endCp = Math.min(codePoints.length, startCp + maxChars)
		windowText = codePoints.slice(startCp, endCp).join('')
		prefix = startCp > 0 ? '…' : ''
		suffix = endCp < codePoints.length ? '…' : ''
	}

	if (pattern === undefined) {
		return `${prefix}${escapeHtml(windowText)}${suffix}`
	}

	pattern.lastIndex = 0
	let cursor = 0
	let out = prefix
	for (const match of windowText.matchAll(pattern)) {
		const start = match.index
		const matched = match[0]
		if (!matched) continue
		if (start > cursor) {
			out += escapeHtml(windowText.slice(cursor, start))
		}
		out += `<mark>${escapeHtml(matched)}</mark>`
		cursor = start + matched.length
	}
	if (cursor < windowText.length) {
		out += escapeHtml(windowText.slice(cursor))
	}
	out += suffix
	return out
}

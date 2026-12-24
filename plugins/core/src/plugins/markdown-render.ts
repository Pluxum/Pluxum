import { escapeHtml } from '@pluxum/domain'
import { Marked, type MarkedExtension, type Tokens } from 'marked'
import { FORUM_FILE } from '../content.ts'

/**
 * What one text may cost to render. Rendering is synchronous, so a text that takes seconds would
 * hold up every other reader: GFM pads each table row to the width of the header (a few bytes of
 * source become thousands of cells), and each emphasis mark scans the rest of its paragraph. Past
 * a limit the remaining tables or marks of the text are shown as typed.
 */
export const TABLE_CELLS_MAX = 5_000
export const EMPHASIS_SCAN_MAX = 2_000_000

/**
 * A Markdown renderer that keeps to the limits above, whoever wrote the source. Its output is not
 * filtered: raw HTML passes through unless the extension says otherwise.
 */
export function createMarkdownRenderer(extension: MarkedExtension): (source: string) => string {
	/** What is left for the text being rendered. */
	const budget = { cells: 0, emphasis: 0 }
	/** Whether the mark `src` starts with may still look for its other end. */
	const mayScan = (src: string): boolean => {
		if (!/^[*_~]/.test(src)) return true
		budget.emphasis -= src.length
		return budget.emphasis >= 0
	}
	const marked = new Marked(extension, {
		async: false,
		// `false` hands over to marked's own tokenizer; `undefined` means no such token here.
		tokenizer: {
			table(src) {
				const table = this.rules.block.table.exec(src)
				if (!table) return undefined
				const columns = (table[1] ?? '').split('|').length
				budget.cells -= columns * (table[0].split('\n').length - 1)
				return budget.cells >= 0 ? false : undefined
			},
			emStrong: (src) => (mayScan(src) ? false : undefined),
			del: (src) => (mayScan(src) ? false : undefined),
		},
	})
	return (source) => {
		budget.cells = TABLE_CELLS_MAX
		budget.emphasis = EMPHASIS_SCAN_MAX
		return marked.parse(source, { async: false })
	}
}

const LINE_BREAK = /^<br\s*\/?>$/i

/** `||藏起来的字||`: inline text hidden until the reader reveals it. */
const SPOILER_INLINE = /^\|\|(?=[^|\s])([^\n]*?[^|\s])\|\|(?!\|)/
/**
 * A block hidden behind a summary line: `:::剧透 标题` (or `:::spoiler`), the content, then a line
 * of `:::` alone. The title is optional.
 */
const SPOILER_BLOCK =
	/^:::(?:剧透|spoiler)(?:[ \t]+([^\n]*?))?[ \t]*\n([\s\S]*?)\n:::[ \t]*(?:\n+|$)/
/** What a spoiler block says when it has no title of its own. */
export const SPOILER_DEFAULT_TITLE = '剧透'

/**
 * The forum's Markdown dialect: CommonMark plus GFM tables, strikethrough and autolinks, with a
 * single newline kept as a line break, and spoilers (`||行内||`, `:::剧透 标题` blocks). Syntax outside the dialect is shown as the text that was
 * typed. The one piece of raw HTML it reads is `<br>`, the GFM way to break a line inside a table
 * cell (and what the composer saves for one).
 */
const renderDialect = createMarkdownRenderer({
	gfm: true,
	breaks: true,
	extensions: [
		{
			name: 'spoiler',
			level: 'inline',
			start: (src: string) => src.indexOf('||'),
			tokenizer(src: string, tokens: Tokens.Generic[]) {
				// The tail of `|||` is not an opening.
				if (tokens.at(-1)?.raw.endsWith('|') === true) return undefined
				const match = SPOILER_INLINE.exec(src)
				if (!match) return undefined
				return {
					type: 'spoiler',
					raw: match[0],
					tokens: this.lexer.inlineTokens(match[1] ?? ''),
				}
			},
			renderer(token) {
				return `<span class="spoiler">${this.parser.parseInline(token.tokens ?? [])}</span>`
			},
		},
		{
			name: 'spoilerBlock',
			level: 'block',
			// marked asks with the first character already dropped, so only a `:::` after a newline is
			// known to start a line; one in the middle of a line would split the paragraph there.
			start(src: string) {
				const at = src.indexOf('\n:::')
				return at === -1 ? undefined : at + 1
			},
			tokenizer(src: string) {
				const match = SPOILER_BLOCK.exec(src)
				if (!match) return undefined
				return {
					type: 'spoilerBlock',
					raw: match[0],
					title: (match[1] ?? '').trim(),
					tokens: this.lexer.blockTokens(match[2] ?? ''),
				}
			},
			renderer(token) {
				const title =
					typeof token.title === 'string' && token.title !== ''
						? token.title
						: SPOILER_DEFAULT_TITLE
				return `<details class="spoiler"><summary>${escapeHtml(title)}</summary>${this.parser.parse(token.tokens ?? [])}</details>\n`
			},
		},
	],
	renderer: {
		// Level 1 belongs to the thread title, and levels below 4 have no style of their own.
		heading({ tokens, depth }: Tokens.Heading): string {
			const level = Math.min(Math.max(depth, 2), 4)
			return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`
		},
		// Raw HTML is text, except a line break. Block-level HTML would otherwise sit outside any
		// paragraph.
		html({ text, block }: Tokens.HTML | Tokens.Tag): string {
			if (!block && LINE_BREAK.test(text)) return '<br>'
			const shown = escapeHtml(block ? text.trim() : text)
			return block ? `<p>${shown.replaceAll('\n', '<br>')}</p>\n` : shown
		},
		// Images of the forum's own files are shown; any other image stays the text that was typed.
		image({ raw, href, text, title }: Tokens.Image): string {
			if (!FORUM_FILE.test(href)) return escapeHtml(raw)
			const titled = title ? ` title="${escapeHtml(title)}"` : ''
			return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${titled}>`
		},
		// Task lists are not part of the dialect; keep the brackets instead of a checkbox.
		checkbox({ checked }: Tokens.Checkbox): string {
			return checked ? '[x] ' : '[ ] '
		},
	},
})

/** Markdown source to HTML. The forum core filters the result before it reaches a page. */
export const renderMarkdown = (source: string): string => renderDialect(source)

import { Marked, type Tokens } from 'marked'

const ESCAPES: Readonly<Record<string, string>> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
}

/**
 * Files the forum serves itself (`/api/forum/ext/<extension>/files/<id>`). Only these become
 * images: an outside address would let a post load anything from anywhere into every reader's
 * browser. The forum core enforces the same rule on the HTML.
 */
const FORUM_FILE =
	/^\/api\/forum\/ext\/[a-z][a-z0-9-]{0,63}\/files\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function escapeHtml(text: string): string {
	return text.replaceAll(/[&<>"']/g, (char) => ESCAPES[char] ?? char)
}

/**
 * The forum's Markdown dialect: CommonMark plus GFM tables, strikethrough and autolinks, with a
 * single newline kept as a line break, and spoilers (`||行内||`, `:::剧透 标题` blocks). Syntax outside the dialect is shown as the text that was
 * typed. The one piece of raw HTML it reads is `<br>`, the GFM way to break a line inside a table
 * cell (and what the composer saves for one).
 */
const marked = new Marked({ gfm: true, breaks: true, async: false })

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

marked.use({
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
			start: (src: string) => src.match(/^:::/m)?.index,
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
export function renderMarkdown(source: string): string {
	return marked.parse(source, { async: false })
}

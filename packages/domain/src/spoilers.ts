// Spoilers: `||行内||` and `:::剧透 标题 … :::` blocks (see forum-markdown). Excerpts, notices,
// cards and feeds show text without its formatting, so they would give a spoiler away; these put a
// placeholder in its place first.

/** What an excerpt shows instead of hidden text. */
export const SPOILER_PLACEHOLDER = '［剧透］'

const SOURCE_BLOCK = /^:::(?:剧透|spoiler)(?:[ \t][^\n]*)?\n[\s\S]*?\n:::[ \t]*$/gmu
const SOURCE_INLINE = /\|\|(?=[^|\s])[^\n]*?[^|\s]\|\|(?!\|)/gu
const HTML_BLOCK = /<details class="spoiler">[\s\S]*?<\/details>/gu
const HTML_INLINE = /<span class="spoiler">[\s\S]*?<\/span>/gu

/** Markdown source with every spoiler replaced by the placeholder. */
export function hideSpoilersInSource(markdown: string): string {
	return markdown
		.replaceAll(SOURCE_BLOCK, SPOILER_PLACEHOLDER)
		.replaceAll(SOURCE_INLINE, SPOILER_PLACEHOLDER)
}

/** Rendered post HTML with every spoiler replaced by the placeholder. */
export function hideSpoilersInHtml(html: string): string {
	return html
		.replaceAll(HTML_BLOCK, `<p>${SPOILER_PLACEHOLDER}</p>`)
		.replaceAll(HTML_INLINE, SPOILER_PLACEHOLDER)
}

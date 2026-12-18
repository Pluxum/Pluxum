import { hideSpoilersInHtml } from '@pluxum/domain'
// What a hover card needs to know: which links it explains and how a post is shortened.

export { previewTarget, type PreviewTarget } from '@pluxum/domain'

/** The text of a rendered post, tags dropped and whitespace folded, cut at `max` characters. */
export function excerptOf(html: string, max: number): string {
	const text = hideSpoilersInHtml(html)
		.replaceAll(/<(?:br|\/p|\/li|\/h[1-6]|\/tr|\/blockquote)\b[^>]*>/gi, ' ')
		.replaceAll(/<[^>]*>/g, '')
		.replaceAll('&amp;', '&')
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"')
		.replaceAll('&#39;', "'")
		.replaceAll(/\s+/g, ' ')
		.trim()
	const chars = Array.from(text)
	return chars.length <= max ? text : `${chars.slice(0, max).join('')}…`
}

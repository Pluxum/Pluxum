// Topics (话题): `#话题#` in a post, as on Weibo. Chinese has no spaces, so a topic is closed by a
// second `#`. Shared by the tags plugin, which files threads under the topics their opening post
// names, and the frontend, which writes and links them.

/** A topic's name is at most this many characters. */
export const TAG_NAME_MAX = 20
/** A thread is filed under at most this many topics; later ones in its text are ignored. */
export const TAGS_PER_THREAD = 5

/** What a name may hold: no spaces, Markdown or URL syntax, or CJK punctuation. */
const NAME_CHAR = '[^\\s#[\\]()<>{}"\'`*_~|\\\\/?&=%，。！？、；：“”‘’（）【】《》「」]'
const NAME = new RegExp(String.raw`^${NAME_CHAR}{1,${TAG_NAME_MAX}}$`, 'u')
const DIGITS = /^\d+$/u

/**
 * `#name#`, not right after a letter, digit or URL character (`page#a#`), and not followed by
 * another `#`. A line starting `#name#` is not a Markdown heading: a heading needs a space.
 */
const TAG = new RegExp(String.raw`(?<![\w&#/=?])#(${NAME_CHAR}{1,${TAG_NAME_MAX}})#(?!#)`, 'gu')

/** Code spans and fenced blocks, where `#…#` is only an example. */
const CODE = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/gu

/** Whether `name` can be a topic. Digits alone are not one: `#3#` is a floor or a count. */
export function isTagName(name: string): boolean {
	return NAME.test(name) && !DIGITS.test(name)
}

/** What makes two spellings the same topic: width and case do not count. */
export function tagKey(name: string): string {
	return name.normalize('NFKC').toLowerCase()
}

/** Where a topic's page is. */
export function tagPath(name: string): string {
	return `/tags/${encodeURIComponent(name)}`
}

/**
 * The distinct topics a Markdown body names, in order of appearance, at most `TAGS_PER_THREAD`.
 * Both a bare `#话题#` and the editor's link `[#话题#](/tags/话题)` count, since the link's text
 * is the same `#话题#`.
 */
export function tagsIn(body: string): string[] {
	const found = new Map<string, string>()
	for (const match of body.replaceAll(CODE, ' ').matchAll(TAG)) {
		const name = match[1] ?? ''
		if (!isTagName(name)) continue
		const key = tagKey(name)
		if (!found.has(key)) found.set(key, name)
		if (found.size >= TAGS_PER_THREAD) break
	}
	return [...found.values()]
}

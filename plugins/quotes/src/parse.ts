import { parseFloorNumber, parseThreadRef } from '@pluxum/domain'

/** At most this many threads or floors are recorded as quoted by one post; the rest are ignored. */
export const QUOTE_LIMIT = 10

/** A thread or floor of this forum that a post links to. Floor 1 is the thread itself. */
export type QuoteTarget = Readonly<{ ref: string; floor: number }>

/** Code spans and fenced blocks, where a link is only an example. */
const CODE = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/gu

/**
 * A link to a thread page: `/t/<ref>`, `/t/<ref>/<floor>` or `/t/<ref>#post-<floor>`, optionally
 * under `/c/<category>`, either root-relative (as the composer writes it, right after `(` or `<`,
 * or on its own) or absolute with a host.
 */
const THREAD_LINK =
	/(?:https?:\/\/([^\s/<>()[\]]+)|(?<=^|[\s(<]))\/(?:c\/[^\s/<>()[\]]+\/)?t\/([^\s/?#<>()[\]]+)(?:\/(\d+))?\/?(?:\?[^\s#<>()[\]]*)?(?:#post-(\d+))?(?=$|[\s)>\]]|[.,;:!?，。；：！？、])/gmu

/**
 * The distinct threads and floors of this forum a Markdown body links to, in order of appearance.
 * Absolute links count only when their host is `host` (the site's own); without one, only
 * root-relative links do.
 */
export function quotedTargets(body: string, host: string | null): QuoteTarget[] {
	const found = new Map<string, QuoteTarget>()
	const own = host?.toLowerCase() ?? null
	for (const match of body.replaceAll(CODE, '').matchAll(THREAD_LINK)) {
		const [, linkHost, rawRef, pathFloor, hashFloor] = match
		if (linkHost !== undefined && linkHost.toLowerCase() !== own) continue
		const ref = decode(rawRef ?? '')
		const parsed = ref === null ? null : parseThreadRef(ref)
		if (ref === null || parsed === null) continue
		const floorText = pathFloor ?? hashFloor
		const floor = floorText === undefined ? 1 : parseFloorNumber(floorText)
		if (floor === null) continue
		// `1001` and `1001-some-slug` are the same thread.
		const key = `${parsed.kind === 'id' ? parsed.id : parsed.number}#${floor}`
		if (!found.has(key)) found.set(key, { ref, floor })
		if (found.size >= QUOTE_LIMIT) break
	}
	return [...found.values()]
}

function decode(segment: string): string | null {
	try {
		return decodeURIComponent(segment)
	} catch {
		return null
	}
}

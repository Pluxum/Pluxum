// Which links on this origin a hover card or a quote card can explain.

export type PreviewTarget =
	| Readonly<{ kind: 'thread'; ref: string; floor: number | null }>
	| Readonly<{ kind: 'user'; handle: string }>

const THREAD_PATH = /^\/(?:c\/[^/]+\/)?t\/([^/?#]+)(?:\/(\d+))?\/?$/
const USER_PATH = /^\/u\/([^/?#]+)\/?$/

/** A decoded path segment; null when its percent-encoding is broken. */
function decoded(segment: string): string | null {
	try {
		return decodeURIComponent(segment)
	} catch {
		return null
	}
}

/** The thread, floor or profile a link on this origin points at; null for any other link. */
export function previewTarget(href: string, origin: string): PreviewTarget | null {
	let url: URL
	try {
		url = new URL(href, origin)
	} catch {
		return null
	}
	if (url.origin !== origin) return null
	const thread = THREAD_PATH.exec(url.pathname)
	if (thread?.[1] !== undefined) {
		const ref = decoded(thread[1])
		if (ref === null) return null
		const floor =
			thread[2] === undefined ? Number(url.hash.slice('#post-'.length)) : Number(thread[2])
		return {
			kind: 'thread',
			ref,
			floor: Number.isSafeInteger(floor) && floor >= 1 ? floor : null,
		}
	}
	const user = USER_PATH.exec(url.pathname)
	const handle = user?.[1] === undefined ? null : decoded(user[1])
	return handle === null ? null : { kind: 'user', handle }
}

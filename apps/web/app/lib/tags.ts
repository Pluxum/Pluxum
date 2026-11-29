// Topics (Pluxum Tags): the shapes its ext actions answer, and the topic page's URL.
import type { RecentThreadDto } from '@pluxum/domain'
import { msg } from '@lingui/core/macro'

/** A topic and how many threads the reader can see under it. */
export type TagSummary = Readonly<{ name: string; threads: number }>

/** `/ext/forum-tags/threads`: one page of a topic, threads as the overview lists them. */
export type TagPageDto = Readonly<{
	tag: TagSummary
	items: RecentThreadDto[]
	page: number
	pageSize: number
	total: number
}>

/** By latest reply (the default) or by when the thread started. */
export type TagOrder = 'active' | 'new'

export const TAG_ORDERS = [
	{ id: 'active', label: msg`最近回复` },
	{ id: 'new', label: msg`新发布` },
] as const satisfies ReadonlyArray<Readonly<{ id: TagOrder; label: unknown }>>

export function tagOrderOf(url: URL): TagOrder {
	return url.searchParams.get('order') === 'new' ? 'new' : 'active'
}

function isTagSummary(value: unknown): value is TagSummary {
	return (
		typeof value === 'object' &&
		value !== null &&
		'name' in value &&
		typeof value.name === 'string' &&
		'threads' in value &&
		typeof value.threads === 'number'
	)
}

/** The topics in an ext answer (`{ items }`); plugin data crosses the API untyped. */
export function tagSummariesOf(body: unknown): TagSummary[] {
	if (typeof body !== 'object' || body === null || !('items' in body)) return []
	return Array.isArray(body.items) ? body.items.filter(isTagSummary) : []
}

// Topics (Pluxum Tags) as the editor's `#` suggestions and the rail's hot list read them.
/** A topic and how many threads the reader can see under it. */
export type TagSummary = Readonly<{ name: string; threads: number }>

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

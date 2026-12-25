import { PLUGIN_API_VERSION } from '@pluxum/sdk'
import semver from 'semver'
import { z } from 'zod'
import { PluginInstallError } from './errors.ts'
import { ADVISORY_LEVELS } from './safety-list.ts'

const REQUEST_TIMEOUT_MS = 8000
const MAX_ANSWER_CHARS = 4 * 1024 * 1024
const PAGE_SIZE = 20
const INDEX_CACHE_TTL_MS = 60_000

const Text = z.record(z.string(), z.string())
const Names = z.array(z.string()).optional().catch(undefined)
const Flag = z.boolean().optional().catch(undefined)
/** Links the market sends end up in an admin's page, so nothing but a web address passes. */
const WebUrl = z.url({ protocol: /^https?$/ })

// What this host reads of a static plugin registry's files; a newer registry may send more.

const EntrySchema = z.object({
	id: z.string(),
	package: z.string(),
	title: Text.catch({}),
	description: z.string().catch(''),
	version: z.string().refine((version) => semver.valid(version) !== null),
	engine: z.string().nullable().catch(null),
	publishedAt: z.string().nullable().catch(null),
	reviewed: z.boolean().catch(false),
	deprecated: z.string().nullable().catch(null),
	advisory: z.string().nullable().catch(null),
})

const IndexSchema = z.object({
	format: z.literal(1),
	generatedAt: z.string().optional(),
	items: z.array(EntrySchema),
})

const ReadmeSchema = z.object({
	html: z.string().nullable().catch(null),
	truncated: z.boolean().catch(false),
})

const PluginSchema = EntrySchema.extend({
	repositoryUrl: WebUrl.nullable().catch(null),
	url: WebUrl.nullable().optional().catch(null),
	publisher: z.string().nullable().catch(null),
	capabilities: z
		.object({
			database: Flag,
			secrets: Flag,
			storage: Flag,
			network: Names,
			slots: Names,
			pages: Names,
			permissions: Names,
			hooks: Names,
		})
		.catch({}),
	hasBrowserCode: z.boolean().catch(false),
	totalBytes: z.number().catch(0),
	versions: z
		.array(
			z.object({
				version: z.string(),
				publishedAt: z.string().nullable().catch(null),
				reviewed: z.boolean().catch(false),
				advisory: z.string().nullable().catch(null),
			}),
		)
		.catch([]),
	advisories: z
		.array(
			z.object({
				id: z.string(),
				package: z.string(),
				versions: z.string(),
				level: z.enum(ADVISORY_LEVELS),
				reason: Text,
				fixedIn: z.string().optional(),
				replacement: z.string().optional(),
				url: WebUrl.optional().catch(undefined),
				publishedAt: z.string(),
			}),
		)
		.catch([]),
	readme: ReadmeSchema.nullable().optional().catch(null),
})

export type MarketPluginReadme = Readonly<z.infer<typeof ReadmeSchema>>

type Fitting<T> = Readonly<T> & {
	/** Its `engine` accepts this host. */
	readonly compatible: boolean
}

export type MarketEntry = Fitting<z.infer<typeof EntrySchema>>
/** One plugin in full, as its page in /admin shows it. */
export type MarketPlugin = Fitting<
	Omit<z.infer<typeof PluginSchema>, 'advisories' | 'readme' | 'url'>
> & {
	readonly url: string | null
	readonly advisories: ReadonlyArray<
		z.infer<typeof PluginSchema>['advisories'][number] & {
			/** It is about the version on show, not only about others. */
			readonly affectsCurrent: boolean
		}
	>
	readonly readme: MarketPluginReadme | null
}

export interface MarketPage {
	readonly items: readonly MarketEntry[]
	readonly total: number
	readonly pageSize: number
}

interface IndexedEntry {
	readonly entry: MarketEntry
	readonly haystack: string
}

interface CachedIndex {
	readonly entries: readonly IndexedEntry[]
	readonly etag: string | undefined
	readonly fetchedAt: number
}

const indexCache = new Map<string, CachedIndex>()

/** Clears the in-memory index cache (used by tests). */
export function clearMarketCatalogCache(): void {
	indexCache.clear()
}

const fitting = <T extends Readonly<{ engine: string | null }>>(item: T): Fitting<T> => ({
	...item,
	compatible: item.engine !== null && semver.satisfies(PLUGIN_API_VERSION, item.engine),
})

function buildHaystack(entry: z.infer<typeof EntrySchema>): string {
	return [entry.id, entry.package, entry.description, ...Object.values(entry.title)]
		.join('\n')
		.toLowerCase()
}

const unavailable = (reason: string, cause?: unknown) =>
	new PluginInstallError(
		'MARKET_UNAVAILABLE',
		`The plugin market could not be read: ${reason}`,
		undefined,
		{ cause },
	)

function baseOrigin(origin: string): string {
	return origin.endsWith('/') ? origin : `${origin}/`
}

async function fetchJson<T>(
	url: URL,
	schema: z.ZodType<T>,
	etag?: string,
): Promise<{ status: 304 } | { status: 404 } | { status: 200; data: T; etag?: string }> {
	try {
		const response = await fetch(url, {
			headers: {
				accept: 'application/json',
				'user-agent': 'pluxum-plugin-installer',
				...(etag === undefined ? {} : { 'if-none-match': etag }),
			},
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		})
		if (response.status === 304) {
			await response.body?.cancel()
			return { status: 304 }
		}
		if (response.status === 404) {
			await response.body?.cancel()
			return { status: 404 }
		}
		if (!response.ok) throw new Error(`it answered ${response.status}`)
		const text = await response.text()
		if (text.length > MAX_ANSWER_CHARS) throw new Error('its answer is too large')
		return {
			status: 200,
			data: schema.parse(JSON.parse(text)),
			etag: response.headers.get('etag') ?? undefined,
		}
	} catch (error) {
		throw unavailable(error instanceof Error ? error.message : String(error), error)
	}
}

async function loadMarketIndex(origin: string): Promise<readonly IndexedEntry[]> {
	const key = baseOrigin(origin)
	const cached = indexCache.get(key)
	const now = Date.now()
	if (cached && now - cached.fetchedAt < INDEX_CACHE_TTL_MS) {
		return cached.entries
	}
	const result = await fetchJson(new URL('index.json', key), IndexSchema, cached?.etag)
	if (result.status === 304 && cached) {
		indexCache.set(key, { ...cached, fetchedAt: now })
		return cached.entries
	}
	if (result.status !== 200) throw unavailable('it has no catalogue')
	const entries: readonly IndexedEntry[] = result.data.items.map((item) => ({
		entry: fitting(item),
		haystack: buildHaystack(item),
	}))
	indexCache.set(key, { entries, etag: result.etag, fetchedAt: now })
	return entries
}

/**
 * Searches the static catalogue at `origin` (`index.json`, cached in memory with ETag
 * revalidation and filtered/paginated locally). It is for finding a package name only: the install
 * downloads from npm and checks everything itself.
 */
export async function searchMarket(
	origin: string,
	query: Readonly<{ q: string; page: number }>,
): Promise<MarketPage> {
	const entries = await loadMarketIndex(origin)
	const words = query.q.toLowerCase().split(/\s+/).filter(Boolean)
	const matched =
		words.length === 0
			? entries
			: entries.filter(({ haystack }) => words.every((word) => haystack.includes(word)))
	const page = Math.max(1, Math.trunc(query.page) || 1)
	const start = (page - 1) * PAGE_SIZE
	return {
		items: matched.slice(start, start + PAGE_SIZE).map(({ entry }) => entry),
		total: matched.length,
		pageSize: PAGE_SIZE,
	}
}

/** One plugin of the static registry at `origin` (`plugins/<id>.json`); `null` when unlisted. */
export async function readMarketPlugin(origin: string, id: string): Promise<MarketPlugin | null> {
	const safeId = encodeURIComponent(id)
	const result = await fetchJson(
		new URL(`plugins/${safeId}.json`, baseOrigin(origin)),
		PluginSchema,
	)
	if (result.status === 404) return null
	if (result.status !== 200) throw unavailable('unexpected response for plugin detail')
	const found = result.data
	const advisories = found.advisories.map((advisory) => ({
		...advisory,
		affectsCurrent: semver.satisfies(found.version, advisory.versions, {
			includePrerelease: true,
		}),
	}))
	return {
		...fitting(found),
		url: found.url ?? null,
		advisories,
		readme: found.readme ?? null,
	}
}

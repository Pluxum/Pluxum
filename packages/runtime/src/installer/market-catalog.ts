import { PLUGIN_API_VERSION } from '@pluxum/sdk'
import semver from 'semver'
import { z } from 'zod'
import { PluginInstallError } from './errors.ts'
import { ADVISORY_LEVELS } from './safety-list.ts'

const REQUEST_TIMEOUT_MS = 8000
const MAX_ANSWER_CHARS = 1024 * 1024
const MARKET_API = '/api/forum/ext/forum-market'

const Text = z.record(z.string(), z.string())
const Names = z.array(z.string()).optional().catch(undefined)
const Flag = z.boolean().optional().catch(undefined)
/** Links the market sends end up in an admin's page, so nothing but a web address passes. */
const WebUrl = z.url({ protocol: /^https?$/ })

// What this host reads of a market's answers; a newer market may send more.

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

const PageSchema = z.object({
	items: z.array(EntrySchema),
	total: z.int().min(0),
	pageSize: z.int().min(1),
})

const PluginSchema = EntrySchema.extend({
	repositoryUrl: WebUrl.nullable().catch(null),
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
})

const ReadmeSchema = z.object({
	html: z.string().nullable().catch(null),
	truncated: z.boolean().catch(false),
})

export type MarketPluginReadme = Readonly<z.infer<typeof ReadmeSchema>>

type Fitting<T> = Readonly<T> & {
	/** Its `engine` accepts this host. */
	readonly compatible: boolean
}

export type MarketEntry = Fitting<z.infer<typeof EntrySchema>>
/** One plugin in full, as its page in /admin shows it. */
export type MarketPlugin = Fitting<Omit<z.infer<typeof PluginSchema>, 'advisories'>> & {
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

const fitting = <T extends Readonly<{ engine: string | null }>>(item: T): Fitting<T> => ({
	...item,
	compatible: item.engine !== null && semver.satisfies(PLUGIN_API_VERSION, item.engine),
})

/** One question to the market at `origin`; `null` when it answers 404. */
async function askMarket<T>(
	origin: string,
	action: string,
	query: Readonly<Record<string, string>>,
	schema: z.ZodType<T>,
): Promise<T | null> {
	const url = new URL(`${MARKET_API}/${action}`, origin)
	for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
	try {
		const response = await fetch(url, {
			headers: { accept: 'application/json', 'user-agent': 'pluxum-plugin-installer' },
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		})
		if (response.status === 404) {
			await response.body?.cancel()
			return null
		}
		if (!response.ok) throw new Error(`it answered ${response.status}`)
		const text = await response.text()
		if (text.length > MAX_ANSWER_CHARS) throw new Error('its answer is too large')
		return schema.parse(JSON.parse(text))
	} catch (error) {
		throw unavailable(error instanceof Error ? error.message : String(error), error)
	}
}

const unavailable = (reason: string, cause?: unknown) =>
	new PluginInstallError(
		'MARKET_UNAVAILABLE',
		`The plugin market could not be read: ${reason}`,
		undefined,
		{ cause },
	)

/**
 * Searches the catalogue of the market at `origin`. It is for finding a package name only: the
 * install downloads from npm and checks everything itself.
 */
export async function searchMarket(
	origin: string,
	query: Readonly<{ q: string; page: number }>,
): Promise<MarketPage> {
	const found = await askMarket(
		origin,
		'search',
		{ q: query.q, page: String(query.page) },
		PageSchema,
	)
	if (found === null) throw unavailable('it has no catalogue')
	return { ...found, items: found.items.map(fitting) }
}

/** One plugin of the market at `origin`; `null` when the market does not list it. */
export async function readMarketPlugin(origin: string, id: string): Promise<MarketPlugin | null> {
	const [found, readme] = await Promise.all([
		askMarket(origin, 'plugin', { id }, PluginSchema),
		askMarket(origin, 'readme', { id }, ReadmeSchema).catch(() => null),
	])
	if (found === null) return null
	const advisories = found.advisories.map((advisory) => ({
		...advisory,
		affectsCurrent: semver.satisfies(found.version, advisory.versions, {
			includePrerelease: true,
		}),
	}))
	return { ...fitting(found), advisories, readme }
}

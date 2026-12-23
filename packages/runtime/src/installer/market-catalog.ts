import { PLUGIN_API_VERSION } from '@pluxum/sdk'
import semver from 'semver'
import { z } from 'zod'
import { PluginInstallError } from './errors.ts'

const REQUEST_TIMEOUT_MS = 8000
const MAX_ANSWER_CHARS = 1024 * 1024

const Text = z.record(z.string(), z.string())

/** What this host reads of a market's answer; a newer market may send more. */
const AnswerSchema = z.object({
	items: z.array(
		z.object({
			id: z.string(),
			package: z.string(),
			title: Text.catch({}),
			description: z.string().catch(''),
			version: z.string(),
			engine: z.string().nullable().catch(null),
			publishedAt: z.string().nullable().catch(null),
			reviewed: z.boolean().catch(false),
			deprecated: z.string().nullable().catch(null),
			advisory: z.string().nullable().catch(null),
		}),
	),
	total: z.int().min(0),
	pageSize: z.int().min(1),
})

type MarketAnswer = z.infer<typeof AnswerSchema>

export type MarketEntry = Readonly<MarketAnswer['items'][number]> & {
	/** Its `engine` accepts this host. */
	readonly compatible: boolean
}

export interface MarketPage {
	readonly items: readonly MarketEntry[]
	readonly total: number
	readonly pageSize: number
}

/**
 * Searches the catalogue of the market at `origin`. It is for finding a package name only: the
 * install downloads from npm and checks everything itself.
 */
export async function searchMarket(
	origin: string,
	query: Readonly<{ q: string; page: number }>,
): Promise<MarketPage> {
	const url = new URL('/api/forum/ext/forum-market/search', origin)
	url.searchParams.set('q', query.q)
	url.searchParams.set('page', String(query.page))
	try {
		const response = await fetch(url, {
			headers: { accept: 'application/json', 'user-agent': 'pluxum-plugin-installer' },
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		})
		if (!response.ok) throw new Error(`it answered ${response.status}`)
		const text = await response.text()
		if (text.length > MAX_ANSWER_CHARS) throw new Error('its answer is too large')
		const { items, total, pageSize } = AnswerSchema.parse(JSON.parse(text))
		return {
			total,
			pageSize,
			items: items.map((item) => ({
				...item,
				compatible: item.engine !== null && semver.satisfies(PLUGIN_API_VERSION, item.engine),
			})),
		}
	} catch (error) {
		throw new PluginInstallError(
			'MARKET_UNAVAILABLE',
			`The plugin market could not be read: ${error instanceof Error ? error.message : String(error)}`,
			undefined,
			{ cause: error },
		)
	}
}

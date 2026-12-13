import type { ForumApiService } from '@pluxum/api'
import type { CategoryActivity } from '@pluxum/core'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { z } from 'zod'

/** The extension's ID: its segment of the ext ingress and its key in `/meta`'s slots. */
export const WEATHER_EXT_ID = 'forum-weather'

/** How often the weather is worked out again. */
export const REFRESH_EVERY = '10m'

export const WEATHER_LEVELS = ['hot', 'sunny', 'cloudy', 'quiet'] as const
export type WeatherLevel = (typeof WEATHER_LEVELS)[number]

export const HOT_MIN_AUTHORS = 3
export const SUNNY_MIN_AUTHORS = 2

/** Weather is for boards only: the notes stream's short posts don't compare with topics. */
const isBoard = (category: { kind: string }): boolean => category.kind === 'board'

/**
 * The weather of a category from its activity: 🔥 `hot` with at least 10 posts in a day, at least
 * `HOT_MIN_AUTHORS` active authors and twice the usual; ⛅ `sunny` with at least 3, at least
 * `SUNNY_MIN_AUTHORS` active authors and no fewer than usual; ☁️ `cloudy` with any; ❄️ `quiet`
 * with none. "Usual" is the trimmed daily average of complete baseline days before (up to 14), at
 * least 1.
 */
export function weatherOf(
	activity: Pick<CategoryActivity, 'last24h' | 'activeAuthors24h' | 'dailyAverage'>,
): WeatherLevel {
	const usual = Math.max(activity.dailyAverage ?? 0, 1)
	if (
		activity.last24h >= 10 &&
		activity.activeAuthors24h >= HOT_MIN_AUTHORS &&
		activity.last24h >= usual * 2
	) {
		return 'hot'
	}
	if (
		activity.last24h >= 3 &&
		activity.activeAuthors24h >= SUNNY_MIN_AUTHORS &&
		activity.last24h >= usual
	) {
		return 'sunny'
	}
	if (activity.last24h > 0) return 'cloudy'
	return 'quiet'
}

export const CategoryWeather = z.object({
	categoryId: z.string(),
	level: z.enum(WEATHER_LEVELS),
	last24h: z.number().int().min(0),
	/** Trimmed posts per day over complete baseline days before (up to 14), rounded to one decimal, or null when too new. */
	dailyAverage: z.number().min(0).nullable(),
})
export type CategoryWeather = z.infer<typeof CategoryWeather>

export const WeatherReport = z.object({
	items: z.array(CategoryWeather),
	updatedAt: z.string().nullable(),
})
export type WeatherReport = z.infer<typeof WeatherReport>

type Forecast = Readonly<{ at: Date; byCategory: ReadonlyMap<string, CategoryWeather> }>

/**
 * 版块天气. Every `REFRESH_EVERY` it reads how busy each category was (the core's
 * `categoryActivity`) and keeps a weather per category in memory: nothing is stored.
 *
 * Contributes:
 * - `uiSlots`: the weather under a category's title (`category.header`), beside each category in
 *   the rail and lists (`category.badges`), and the home sidebar weather summary (`home.sidebar`);
 * - `extActions` `GET /api/forum/ext/forum-weather/all`: the weather of every category the reader
 *   may see.
 */
export class ForumWeatherPlugin extends definePlugin({
	id: 'weather',
	inject: ['forum', 'api'],
}) {
	private forecast: Forecast | null = null
	private pending: Promise<Forecast> | null = null

	override setup(): void {
		this.forum.registerUiSlots({
			id: WEATHER_EXT_ID,
			slots: ['category.header', 'category.badges', 'home.sidebar'],
		})
		this.registerActions(this.api)
		this.ctx.jobs.memoryEvery(REFRESH_EVERY, 'refresh', async () => {
			await this.refresh()
		})
	}

	private registerActions(api: ForumApiService): void {
		api.registerExtAction({
			extId: WEATHER_EXT_ID,
			action: 'all',
			method: 'GET',
			login: false,
			input: z.object({}),
			output: WeatherReport,
			handle: async ({ principal }) => {
				const forecast = await this.current()
				const visible = await this.forum.listCategories(principal)
				const items = visible.filter(isBoard).map(
					(category) =>
						forecast.byCategory.get(category.id) ?? {
							categoryId: category.id,
							level: 'quiet' as const,
							last24h: 0,
							dailyAverage: null,
						},
				)
				return Result.ok({ items, updatedAt: forecast.at.toISOString() })
			},
		})
	}

	/** The latest forecast, worked out now when there is none yet. */
	private async current(): Promise<Forecast> {
		return this.forecast ?? (await this.refresh())
	}

	/** Works the weather out again; concurrent callers share one reading. */
	private refresh(): Promise<Forecast> {
		if (this.pending !== null) return this.pending
		this.pending = (async () => {
			try {
				const activity = await this.forum.categoryActivity()
				const byCategory = new Map(
					activity.map((entry) => [
						entry.categoryId,
						{
							categoryId: entry.categoryId,
							level: weatherOf(entry),
							last24h: entry.last24h,
							dailyAverage:
								entry.dailyAverage === null ? null : Math.round(entry.dailyAverage * 10) / 10,
						},
					]),
				)
				this.forecast = { at: new Date(), byCategory }
				return this.forecast
			} catch (error) {
				this.ctx.log.error('could not work out the weather', { error })
				throw error
			} finally {
				this.pending = null
			}
		})()
		return this.pending
	}
}

export default ForumWeatherPlugin

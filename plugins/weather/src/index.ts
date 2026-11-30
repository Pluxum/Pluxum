import { ForumApiPlugin } from '@pluxum/api'
import { ForumCorePlugin, type CategoryActivity } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import type { Workbench } from '@pluxel/workbench'
import { Type, type Static } from 'typebox'
import { WeatherWorkbench, type WeatherStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

/** The extension's ID: its segment of the ext ingress and its key in `/meta`'s slots. */
export const WEATHER_EXT_ID = 'forum-weather'

/** How often the weather is worked out again. */
export const REFRESH_MS = 10 * 60_000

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

export const CategoryWeather = Type.Object({
	categoryId: Type.String(),
	level: Type.Union([
		Type.Literal('hot'),
		Type.Literal('sunny'),
		Type.Literal('cloudy'),
		Type.Literal('quiet'),
	]),
	last24h: Type.Integer({ minimum: 0 }),
	/** Trimmed posts per day over complete baseline days before (up to 14), rounded to one decimal, or null when too new. */
	dailyAverage: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
})
export type CategoryWeather = Static<typeof CategoryWeather>

export const WeatherReport = Type.Object({
	items: Type.Array(CategoryWeather),
	updatedAt: Type.Union([Type.String(), Type.Null()]),
})
export type WeatherReport = Static<typeof WeatherReport>

type Forecast = Readonly<{ at: Date; byCategory: ReadonlyMap<string, CategoryWeather> }>

/**
 * 版块天气. Every `REFRESH_MS` it reads how busy each category was (the core's
 * `categoryActivity`) and keeps a weather per category in memory: nothing is stored.
 *
 * Contributes:
 * - `uiSlots`: the weather under a category's title (`category.header`), beside each category in
 *   the rail and lists (`category.badges`), and the home sidebar weather summary (`home.sidebar`);
 * - `extActions` `GET /api/forum/ext/forum-weather/all`: the weather of every category the reader
 *   may see.
 */
@Plugin({ displayName: 'Pluxum Weather' })
export class ForumWeatherPlugin extends BasePlugin {
	private forecast: Forecast | null = null
	private pending: Promise<Forecast> | null = null

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
	) {
		super()
	}

	protected override init(): void {
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: WEATHER_EXT_ID,
				slots: ['category.header', 'category.badges', 'home.sidebar'],
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: WEATHER_EXT_ID,
				action: 'all',
				method: 'GET',
				login: false,
				input: Type.Object({}),
				output: WeatherReport,
				handle: async ({ principal }) => {
					const forecast = await this.current()
					const visible = await this.core.listCategories(principal)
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
			}),
		)
		const timer = setInterval(() => void this.refresh().catch(() => {}), REFRESH_MS)
		this.ctx.effects.defer(() => clearInterval(timer))
		this.ctx.service(WorkbenchRef)?.publish(WeatherWorkbench, {
			weather: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<WeatherStatus> {
		const forecast = await this.current()
		const counts = { hot: 0, sunny: 0, cloudy: 0, quiet: 0 }
		const categories = await this.core.listCategories({ userId: null, roles: ['admin'] })
		for (const category of categories.filter(isBoard)) {
			counts[forecast.byCategory.get(category.id)?.level ?? 'quiet'] += 1
		}
		return { ...counts, updatedAt: forecast.at.toISOString() }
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
				const activity = await this.core.categoryActivity()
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
				this.ctx.logger.error('could not work out the weather', { error })
				throw error
			} finally {
				this.pending = null
			}
		})()
		return this.pending
	}
}

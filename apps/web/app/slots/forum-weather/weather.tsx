import { useQuery } from '@tanstack/react-query'
import { CloudSun, Flame, Moon, Sun, type LucideIcon } from 'lucide-react'
import { useRouteLoaderData } from 'react-router'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import { StageLink } from '../../components/stage/stage'
import { Panel } from '../../components/ui/display'
import { getForumJson } from '../../lib/query'
import { STREAM_LABEL } from '../../lib/stream'
import type { loader as rootLoader } from '../../root'
import type { loader as forumStageLoader } from '../../routes/forum-stage'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-weather'
/** The plugin works the weather out every 10 minutes; asking more often shows nothing new. */
const WEATHER_STALE_MS = 5 * 60_000
const MAX_SUMMARY_ITEMS = 4

type Level = 'hot' | 'sunny' | 'cloudy' | 'quiet'
type Weather = Readonly<{
	categoryId: string
	level: Level
	last24h: number
	dailyAverage: number | null
}>

const LEVEL_ORDER: readonly Level[] = ['hot', 'sunny', 'cloudy', 'quiet']

type LevelStyle = Readonly<{
	icon: LucideIcon
	iconTone: string
	chip: string
	pill: string
	labelTone: string
	label: MessageDescriptor
}>

const LEVELS: Readonly<Record<Level, LevelStyle>> = {
	hot: {
		icon: Flame,
		iconTone: 'text-warning',
		chip: 'bg-warning-soft text-warning',
		pill: 'border-[color-mix(in_srgb,var(--c-warning)_35%,var(--c-line))] bg-warning-soft',
		labelTone: 'text-[color-mix(in_srgb,var(--c-warning)_65%,var(--c-text-strong))]',
		label: msg`热闹`,
	},
	sunny: {
		icon: Sun,
		iconTone: 'text-accent',
		chip: 'bg-accent-soft text-accent',
		pill: 'border-[color-mix(in_srgb,var(--c-accent)_35%,var(--c-line))] bg-accent-soft',
		labelTone: 'text-[color-mix(in_srgb,var(--c-accent)_65%,var(--c-text-strong))]',
		label: msg`活跃`,
	},
	cloudy: {
		icon: CloudSun,
		iconTone: 'text-ink',
		chip: 'bg-control text-ink',
		pill: 'border-line bg-panel',
		labelTone: 'text-ink-strong',
		label: msg`平稳`,
	},
	quiet: {
		icon: Moon,
		iconTone: 'text-ink-weak/65',
		chip: 'text-ink-weak/65',
		pill: 'border-line-soft bg-panel',
		labelTone: 'text-ink-weak',
		label: msg`安静`,
	},
}

function isWeather(value: unknown): value is Weather {
	return (
		typeof value === 'object' &&
		value !== null &&
		'categoryId' in value &&
		typeof value.categoryId === 'string' &&
		'level' in value &&
		typeof value.level === 'string' &&
		value.level in LEVELS &&
		'last24h' in value &&
		typeof value.last24h === 'number' &&
		'dailyAverage' in value &&
		(value.dailyAverage === null || typeof value.dailyAverage === 'number')
	)
}

/** Every category's weather, one request shared by every badge and summary on the page. */
function useAllWeather(): ReadonlyMap<string, Weather> | undefined {
	return useQuery({
		queryKey: [EXT_ID, 'all'],
		queryFn: async ({ signal }) => {
			const body = await getForumJson<{ items?: unknown }>(`/ext/${EXT_ID}/all`, signal)
			const items = Array.isArray(body.items) ? body.items.filter(isWeather) : []
			return new Map(items.map((item) => [item.categoryId, item]))
		},
		staleTime: WEATHER_STALE_MS,
	}).data
}

function useWeather(categoryId: string): Weather | undefined {
	return useAllWeather()?.get(categoryId)
}

/** 「24 小时 N 帖 · 日均 M 帖」, or 「24 小时 N 帖」 before a baseline exists. */
function useDetail(weather: Weather): string {
	const { t } = useLingui()
	const posts = weather.last24h
	if (weather.dailyAverage === null) return t`24 小时 ${posts} 帖`
	const usual = weather.dailyAverage
	return t`24 小时 ${posts} 帖 · 日均 ${usual} 帖`
}

/** `category.header`: the category's weather under its title, as an independent pill tag. */
export function WeatherHeader({ category, compact }: SlotProps['category.header']) {
	const { i18n } = useLingui()
	const weather = useWeather(category.id)
	if (compact === true || weather === undefined) return null
	return <WeatherLine weather={weather} label={i18n._(LEVELS[weather.level].label)} />
}

function WeatherLine({ weather, label }: { weather: Weather; label: string }) {
	const detail = useDetail(weather)
	const { icon: Icon, iconTone, pill, labelTone } = LEVELS[weather.level]
	return (
		<div className="-mt-2 mb-3 flex">
			<p
				className={`inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-[2px] border px-2 py-1 text-meta ${pill}`}
			>
				<Icon aria-hidden size={14} strokeWidth={2} className={`shrink-0 ${iconTone}`} />
				<span className={`font-bold ${labelTone}`}>{label}</span>
				<span aria-hidden className="text-ink-weak/60">
					·
				</span>
				<span className="text-ink-weak tabular-nums">{detail}</span>
			</p>
		</div>
	)
}

/** `category.badges`: the weather's badge beside a category in the rail and lists; details on hover. */
export function WeatherBadge({ categoryId }: SlotProps['category.badges']) {
	const weather = useWeather(categoryId)
	if (weather === undefined) return null
	return <WeatherIcon weather={weather} />
}

function WeatherIcon({ weather }: { weather: Weather }) {
	const { i18n } = useLingui()
	const { icon: Icon, chip, label: labelMessage } = LEVELS[weather.level]
	const label = i18n._(labelMessage)
	const detail = useDetail(weather)
	return (
		<span
			role="img"
			aria-label={label}
			title={`${label} · ${detail}`}
			className={`inline-flex size-5 shrink-0 items-center justify-center rounded-[2px] ${chip}`}
		>
			<Icon aria-hidden size={13} strokeWidth={weather.level === 'quiet' ? 1.75 : 2} />
		</span>
	)
}

/** `home.sidebar`: weather counts across visible categories and the busiest ones right now. */
export function WeatherSummary() {
	const { t, i18n } = useLingui()
	const weatherMap = useAllWeather()
	const categories =
		useRouteLoaderData<typeof forumStageLoader>('routes/forum-stage')?.categories ?? []
	const stream = useRouteLoaderData<typeof rootLoader>('root')?.meta?.stream ?? null
	if (weatherMap === undefined) return null

	const entries: Array<{ id: string; slug: string; name: string; weather: Weather }> = []
	const seen = new Set<string>()
	if (stream !== null) {
		const streamWeather = weatherMap.get(stream.id)
		if (streamWeather !== undefined) {
			seen.add(stream.id)
			entries.push({
				id: stream.id,
				slug: stream.slug,
				name: i18n._(STREAM_LABEL),
				weather: streamWeather,
			})
		}
	}
	for (const category of categories) {
		if (seen.has(category.id)) continue
		const weather = weatherMap.get(category.id)
		if (weather === undefined) continue
		seen.add(category.id)
		entries.push({ id: category.id, slug: category.slug, name: category.name, weather })
	}
	if (entries.length === 0) return null

	const counts: Record<Level, number> = { hot: 0, sunny: 0, cloudy: 0, quiet: 0 }
	for (const entry of entries) counts[entry.weather.level] += 1

	const highlights = entries
		.filter((entry) => entry.weather.level !== 'quiet')
		.toSorted((a, b) => {
			const rankDiff = LEVEL_ORDER.indexOf(a.weather.level) - LEVEL_ORDER.indexOf(b.weather.level)
			return rankDiff !== 0 ? rankDiff : b.weather.last24h - a.weather.last24h
		})
		.slice(0, MAX_SUMMARY_ITEMS)

	return (
		<section aria-labelledby="weather-summary-heading">
			<h2 id="weather-summary-heading" className="section-label mb-3">
				<Trans>版块天气</Trans>
			</h2>
			<Panel className="flex flex-col divide-y divide-line">
				<dl className="grid grid-cols-4 gap-1 px-3 py-3 text-center">
					{LEVEL_ORDER.map((level) => {
						const { icon: Icon, iconTone, label } = LEVELS[level]
						const count = counts[level]
						return (
							<div key={level} className="flex flex-col items-center gap-0.5">
								<dt className="flex flex-col items-center gap-1">
									<Icon
										aria-hidden
										size={14}
										strokeWidth={level === 'quiet' ? 1.75 : 2}
										className={count > 0 ? iconTone : 'text-ink-weak/40'}
									/>
									<span className="sr-only">{i18n._(label)}</span>
								</dt>
								<dd
									className={`text-ui font-bold tabular-nums ${
										count > 0 ? 'text-ink-strong' : 'text-ink-weak/50'
									}`}
								>
									{count}
								</dd>
								<span aria-hidden className="text-ink-weak text-micro">
									{i18n._(label)}
								</span>
							</div>
						)
					})}
				</dl>
				{highlights.length > 0 ? (
					<ul className="px-3 py-2">
						{highlights.map((entry) => {
							const posts = entry.weather.last24h
							return (
								<li key={entry.id}>
									<StageLink
										to={`/c/${entry.slug}`}
										prefetch="intent"
										className="hover:bg-hover flex items-center gap-2 rounded-[2px] px-2 py-1.5"
									>
										<WeatherIcon weather={entry.weather} />
										<span className="text-ink min-w-0 flex-1 truncate">{entry.name}</span>
										<span className="text-ink-weak shrink-0 text-meta tabular-nums">
											{t`${posts} 帖`}
										</span>
									</StageLink>
								</li>
							)
						})}
					</ul>
				) : (
					<p className="text-ink-weak px-4 py-2.5 text-center text-meta">
						<Trans>近 24 小时各版块都很安静</Trans>
					</p>
				)}
			</Panel>
		</section>
	)
}

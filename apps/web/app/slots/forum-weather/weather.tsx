import { useQuery } from '@tanstack/react-query'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'

import { getForumJson } from '../../lib/query'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-weather'
/** The plugin works the weather out every 10 minutes; asking more often shows nothing new. */
const WEATHER_STALE_MS = 5 * 60_000

type Level = 'hot' | 'sunny' | 'cloudy' | 'quiet'
type Weather = Readonly<{ categoryId: string; level: Level; last24h: number; dailyAverage: number }>

const LEVELS: Readonly<Record<Level, Readonly<{ icon: string; label: MessageDescriptor }>>> = {
	hot: { icon: '🔥', label: msg`热闹` },
	sunny: { icon: '☀️', label: msg`活跃` },
	cloudy: { icon: '⛅', label: msg`平稳` },
	quiet: { icon: '🌙', label: msg`安静` },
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
		typeof value.dailyAverage === 'number'
	)
}

/** Every category's weather, one request shared by every badge on the page. */
function useWeather(categoryId: string): Weather | undefined {
	return useQuery({
		queryKey: [EXT_ID, 'all'],
		queryFn: async ({ signal }) => {
			const body = await getForumJson<{ items?: unknown }>(`/ext/${EXT_ID}/all`, signal)
			const items = Array.isArray(body.items) ? body.items.filter(isWeather) : []
			return new Map(items.map((item) => [item.categoryId, item]))
		},
		staleTime: WEATHER_STALE_MS,
	}).data?.get(categoryId)
}

/** 「近 24 小时 N 帖，平时每天 M 帖」 */
function useDetail(weather: Weather): string {
	const { t } = useLingui()
	const posts = weather.last24h
	const usual = weather.dailyAverage
	return t`近 24 小时 ${posts} 帖，平时每天 ${usual} 帖`
}

/** `category.header`: the category's weather under its title, with what it is based on. */
export function WeatherHeader({ category }: SlotProps['category.header']) {
	const { i18n } = useLingui()
	const weather = useWeather(category.id)
	if (weather === undefined) return null
	return <WeatherLine weather={weather} label={i18n._(LEVELS[weather.level].label)} />
}

function WeatherLine({ weather, label }: { weather: Weather; label: string }) {
	const detail = useDetail(weather)
	return (
		<p className="text-ink-weak -mt-2 mb-4 flex items-center gap-1.5 text-meta">
			<span aria-hidden>{LEVELS[weather.level].icon}</span>
			<span className="text-ink">{label}</span>
			<span aria-hidden>·</span>
			<span className="tabular-nums">{detail}</span>
		</p>
	)
}

/** `category.badges`: the weather's icon beside a category in a list; its words on hover. */
export function WeatherBadge({ categoryId }: SlotProps['category.badges']) {
	const weather = useWeather(categoryId)
	if (weather === undefined) return null
	return <WeatherIcon weather={weather} />
}

function WeatherIcon({ weather }: { weather: Weather }) {
	const { i18n } = useLingui()
	const label = i18n._(LEVELS[weather.level].label)
	const detail = useDetail(weather)
	return (
		<span
			role="img"
			aria-label={label}
			title={`${label} · ${detail}`}
			className="shrink-0 text-meta"
		>
			{LEVELS[weather.level].icon}
		</span>
	)
}

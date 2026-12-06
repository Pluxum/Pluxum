import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const WeatherStatus = v.pipe(
	v.object({
		hot: count('🔥 热闹'),
		sunny: count('⛅ 活跃'),
		cloudy: count('☁️ 平稳'),
		quiet: count('❄️ 安静'),
		updatedAt: v.pipe(v.string(), f.formMeta({ title: '上次计算' })),
	}),
	f.formMeta({ title: '各版块天气' }),
)
export type WeatherStatus = v.InferOutput<typeof WeatherStatus>

export const WeatherWorkbench = workbench.define(import.meta.url, {
	weather: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(WeatherStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/weather',
			title: '版块天气',
			icon: 'chart-bar',
			navigation: { label: '版块天气', group: { id: 'forum-content', label: '内容与互动' } },
			order: 131,
		},
	}),
})

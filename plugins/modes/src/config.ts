import { z } from 'zod'
import { ForumAnonymousConfig } from './features/anonymous.ts'
import { ForumScheduleConfig } from './features/schedule.ts'

const toggle = (title: string) =>
	z
		.boolean()
		.default(true)
		.meta({ title, 'x-ui': { widget: 'switch' } })

/** The features Pluxum Thread Modes can run; each starts and stops on its own. */
export const FEATURE_IDS = ['polls', 'wiki', 'live', 'schedule', 'anonymous'] as const
export type FeatureId = (typeof FEATURE_IDS)[number]

export const FEATURE_LABELS: Readonly<Record<FeatureId, string>> = {
	polls: '投票',
	wiki: 'Wiki 楼',
	live: '现场帖',
	schedule: '定时与时间胶囊',
	anonymous: '树洞马甲',
}

/** Pluxum Thread Modes' settings. A saved change restarts the plugin, which applies it. */
export const ForumModesConfig = z.object({
	features: z
		.object({
			polls: toggle(FEATURE_LABELS.polls),
			wiki: toggle(FEATURE_LABELS.wiki),
			live: toggle(FEATURE_LABELS.live),
			schedule: toggle(FEATURE_LABELS.schedule),
			anonymous: toggle(FEATURE_LABELS.anonymous),
		})
		.prefault({})
		.meta({ title: '功能', description: '关掉的功能不再显示，已有数据保留' }),
	schedule: ForumScheduleConfig.prefault({}).meta({ title: '定时与时间胶囊' }),
	anonymous: ForumAnonymousConfig.prefault({}).meta({ title: '树洞马甲' }),
})
export type ForumModesConfig = z.infer<typeof ForumModesConfig>

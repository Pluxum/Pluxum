import * as v from 'valibot'
import * as f from 'valibot-form'
import { ForumAnonymousConfig } from './features/anonymous'
import { ForumScheduleConfig } from './features/schedule'

const FEATURES = { id: 'features', title: '功能', order: 0 }
const SCHEDULE = { id: 'schedule', title: '定时与时间胶囊', order: 1 }
const ANONYMOUS = { id: 'anonymous', title: '树洞马甲', order: 2 }

const toggle = (title: string) => v.optional(v.pipe(v.boolean(), f.formMeta({ title })), true)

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

/** Pluxum Thread Modes' settings. A saved change applies at once, switches included. */
export const ForumModesConfig = v.object({
	features: v.optional(
		v.pipe(
			v.object({
				polls: toggle(FEATURE_LABELS.polls),
				wiki: toggle(FEATURE_LABELS.wiki),
				live: toggle(FEATURE_LABELS.live),
				schedule: toggle(FEATURE_LABELS.schedule),
				anonymous: toggle(FEATURE_LABELS.anonymous),
			}),
			f.formMeta({
				title: '功能',
				description: '关掉的功能不再显示，已有数据保留',
				section: FEATURES,
			}),
			f.objectMeta({ variant: 'stack' }),
		),
		{},
	),
	schedule: v.optional(
		v.pipe(
			ForumScheduleConfig,
			f.formMeta({ title: '定时与时间胶囊', section: SCHEDULE }),
			f.objectMeta({ variant: 'stack' }),
		),
		{},
	),
	anonymous: v.optional(
		v.pipe(
			ForumAnonymousConfig,
			f.formMeta({ title: '树洞马甲', section: ANONYMOUS }),
			f.objectMeta({ variant: 'stack' }),
		),
		{},
	),
})
export type ForumModesConfig = v.InferOutput<typeof ForumModesConfig>

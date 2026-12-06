import * as v from 'valibot'
import * as f from 'valibot-form'
import { ForumReactionsConfig } from './features/reactions'
import { ForumReviveConfig } from './features/revive'

const FEATURES = { id: 'features', title: '功能', order: 0 }
const REACTIONS = { id: 'reactions', title: '点赞与「有用」', order: 1 }
const REVIVE = { id: 'revive', title: '老帖被顶起', order: 2 }

const toggle = (title: string) => v.optional(v.pipe(v.boolean(), f.formMeta({ title })), true)

/** The features Pluxum Interactions can run; each starts and stops on its own. */
export const FEATURE_IDS = [
	'reactions',
	'solved',
	'reads',
	'drafts',
	'revive',
	'mentions',
	'outline',
] as const
export type FeatureId = (typeof FEATURE_IDS)[number]

/** Pluxum Interactions' settings. A saved change applies at once, switches included. */
export const ForumPostsConfig = v.object({
	features: v.optional(
		v.pipe(
			v.object({
				reactions: toggle('点赞与「有用」'),
				solved: toggle('采纳答案'),
				reads: toggle('未读标记'),
				drafts: toggle('草稿同步'),
				revive: toggle('老帖被顶起'),
				mentions: toggle('@提及'),
				outline: toggle('楼层时间线'),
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
	reactions: v.optional(
		v.pipe(
			ForumReactionsConfig,
			f.formMeta({ title: '点赞与「有用」', section: REACTIONS }),
			f.objectMeta({ variant: 'stack' }),
		),
		{},
	),
	revive: v.optional(
		v.pipe(
			ForumReviveConfig,
			f.formMeta({ title: '老帖被顶起', section: REVIVE }),
			f.objectMeta({ variant: 'stack' }),
		),
		{},
	),
})
export type ForumPostsConfig = v.InferOutput<typeof ForumPostsConfig>

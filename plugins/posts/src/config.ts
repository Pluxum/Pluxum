import { z } from 'zod'

const toggle = (title: string) =>
	z
		.boolean()
		.default(true)
		.meta({ title, 'x-ui': { widget: 'switch' } })

const weight = (title: string, description: string, fallback: number) =>
	z
		.number()
		.int()
		.min(0)
		.max(20)
		.default(fallback)
		.meta({ title, description, 'x-ui': { step: 1 } })

/** The features Pluxum Interactions can run, each with its own switch. */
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

export const ForumReactionsConfig = z.object({
	likeWeight: weight('点赞的热度', '回复计 1 分，仅影响新操作', 1),
	usefulWeight: weight('「有用」的热度', '仅影响新操作', 3),
	/** Slugs of the categories whose topics offer 「有用」; everywhere else there is the like alone. */
	usefulCategories: z
		.array(z.string().trim().toLowerCase().min(1).max(64))
		.default([])
		.meta({
			title: '开启「有用」的版块',
			description: '填版块 slug，其余仅点赞',
			'x-ui': { itemLabel: '版块标识', addLabel: '添加版块' },
		}),
})
export type ForumReactionsConfig = z.infer<typeof ForumReactionsConfig>

export const ForumReviveConfig = z.object({
	dormantDays: z
		.number()
		.int()
		.min(7)
		.max(3650)
		.default(180)
		.meta({
			title: '沉睡天数',
			description: '仅影响新回复',
			'x-ui': { step: 30 },
		}),
})
export type ForumReviveConfig = z.infer<typeof ForumReviveConfig>

/** Pluxum Interactions' settings. A saved change restarts the plugin, which applies it. */
export const ForumPostsConfig = z.object({
	features: z
		.object({
			reactions: toggle('点赞与「有用」'),
			solved: toggle('采纳答案'),
			reads: toggle('未读标记'),
			drafts: toggle('草稿同步'),
			revive: toggle('老帖被顶起'),
			mentions: toggle('@提及'),
			outline: toggle('楼层时间线'),
		})
		.prefault({})
		.meta({ title: '功能', description: '关闭后保留已有数据' }),
	reactions: ForumReactionsConfig.prefault({}).meta({ title: '点赞与「有用」' }),
	revive: ForumReviveConfig.prefault({}).meta({ title: '老帖被顶起' }),
})
export type ForumPostsConfig = z.infer<typeof ForumPostsConfig>

import { LIMITS, THEME_IDS } from '@pluxum/domain'
import { z } from 'zod'

const text = (max: number) => z.string().trim().min(1).max(max)

/**
 * Pluxum Core's settings: the site's name and blurbs, the note length limit and how fast "hot"
 * forgets. The footer is the Pluxum Footer plugin's. Every value is read per request, so a saved
 * change shows on the next page load.
 */
export const ForumCoreConfig = z.object({
	site: z
		.object({
			name: text(40).default('Pluxum').meta({
				title: '站点名称',
				description: '显示在顶栏、页面标题和分享卡片上',
			}),
			tagline: z.string().trim().max(80).default('万物皆插件').meta({
				title: '标语',
				description: '页脚中站点名称下方的一行字，可留空',
			}),
			description: z
				.string()
				.trim()
				.max(200)
				.default('万物皆插件的论坛')
				.meta({
					title: '站点简介',
					description: '首页的 meta description，用于搜索引擎摘要',
					'x-ui': { widget: 'textarea' },
				}),
			defaultTheme: z
				.enum(THEME_IDS)
				.default('nord')
				.meta({
					title: '默认主题',
					description: '访客自己选主题之前看到的主题',
					'x-ui': {
						control: 'select',
						enumLabels: {
							nord: 'Nord（暗）',
							dusk: 'Dusk（暗）',
							frost: 'Frost（亮）',
							sand: 'Sand（亮）',
						},
					},
				}),
		})
		.prefault({})
		.meta({ title: '站点信息' }),
	social: z
		.object({
			noteBodyMax: z
				.number()
				.int()
				.min(20)
				.max(LIMITS.postBodyMax)
				.default(LIMITS.noteBodyMax)
				.meta({
					title: '动态字数上限',
					description: '一条动态正文最多多少个字。主题帖和回复不受影响',
					'x-ui': { step: 50 },
				}),
			hotGravity: z
				.number()
				.min(0.5)
				.max(3)
				.default(1.5)
				.meta({
					title: '热门衰减',
					description:
						'“热门”按 (回复数 + 互动分) ÷ (发布后小时数 + 2) 的这个次方排序。越大，新帖越容易排在前面',
					'x-ui': { step: 0.1 },
				}),
		})
		.prefault({})
		.meta({ title: '动态与热度' }),
})

export type ForumCoreConfig = z.infer<typeof ForumCoreConfig>

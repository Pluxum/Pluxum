import { LIMITS, SECONDARY_LOCALES, THEME_IDS } from '@pluxum/domain'
import { z } from 'zod'

const text = (max: number) => z.string().trim().min(1).max(max)

const siteLocaleFields = z.object({
	name: z.string().trim().max(40).default('').meta({ title: '站点名称' }),
	tagline: z.string().trim().max(80).default('').meta({ title: '标语' }),
	description: z
		.string()
		.trim()
		.max(200)
		.default('')
		.meta({
			title: '站点简介',
			'x-ui': { widget: 'textarea' },
		}),
})

const siteI18nSchema = z
	.object(
		Object.fromEntries(
			SECONDARY_LOCALES.map((locale) => [
				locale.id,
				siteLocaleFields.prefault({}).meta({ title: locale.label }),
			]),
		),
	)
	.prefault({})
	.meta({
		title: '多语言翻译',
		description: '留空使用默认文字',
		'x-ui': { widget: 'locale-group' },
	})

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
			}),
			tagline: z.string().trim().max(80).default('万物皆插件').meta({
				title: '标语',
				description: '页脚副标题，可留空',
			}),
			description: z
				.string()
				.trim()
				.max(200)
				.default('万物皆插件的论坛')
				.meta({
					title: '站点简介',
					description: 'SEO 摘要',
					'x-ui': { widget: 'textarea' },
				}),
			defaultTheme: z
				.enum(THEME_IDS)
				.default('nord')
				.meta({
					title: '默认主题',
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
			i18n: siteI18nSchema,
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
					description: '不影响主题和回复',
					'x-ui': { step: 50 },
				}),
			hotGravity: z
				.number()
				.min(0.5)
				.max(3)
				.default(1.5)
				.meta({
					title: '热门衰减',
					description: '(回复+互动) / (小时+2)^n，越大新帖越靠前',
					'x-ui': { step: 0.1 },
				}),
		})
		.prefault({})
		.meta({ title: '动态与热度' }),
	/**
	 * Which extension draws a replaceable host component, by component name; null keeps the
	 * built-in one. Chosen on the plugins page, where the running extensions' offers are known.
	 */
	replacements: z
		.record(z.string().min(1).max(64), z.string().min(1).max(128).nullable())
		.default({})
		.meta({ title: '界面组件', 'x-ui': { hidden: true } }),
})

export type ForumCoreConfig = z.infer<typeof ForumCoreConfig>

import { FOOTER_ICONS, pruneLocalizedStrings, SECONDARY_LOCALES } from '@pluxum/domain'
import {
	FOOTER_GROUP_MAX,
	FOOTER_LABEL_MAX,
	FOOTER_LINKS_MAX,
	FOOTER_NOTE_MAX,
	FOOTER_NOTES_MAX,
	isFooterHref,
} from '../footer.ts'
import { definePlugin } from '@pluxum/sdk'
import { z } from 'zod'

/** The contributor's ID in Pluxum Core's footer registry. */
export const FOOTER_CONTRIBUTOR_ID = 'forum-footer'

const text = (max: number) => z.string().trim().min(1).max(max)

const localeStrings = (max: number) =>
	z
		.object(
			Object.fromEntries(
				SECONDARY_LOCALES.map((locale) => [
					locale.id,
					z.string().trim().max(max).default('').meta({ title: locale.label }),
				]),
			),
		)
		.prefault({})
		.meta({
			title: '多语言翻译',
			description: '留空使用默认文字',
			'x-ui': { widget: 'locale-group' },
		})

const href = z
	.string()
	.trim()
	.refine(isFooterHref, '链接须是论坛内路径（/ 开头）、http(s) 地址或 mailto:/tel:/sms: 链接')
	.meta({
		title: '链接',
		description: '论坛内路径（/ 开头）、http(s) 地址，或 mailto:/tel:/sms: 链接',
		'x-ui': { placeholder: '/c/general、https://… 或 mailto:…' },
	})

const label = text(FOOTER_LABEL_MAX).meta({ title: '文字' })

const FooterLink = z.object({ label, labelI18n: localeStrings(FOOTER_LABEL_MAX), href })

const FooterIconLink = z.object({
	icon: z.enum(FOOTER_ICONS).meta({
		title: '图标',
		'x-ui': { enumLabels: { github: 'GitHub', rss: 'RSS', mail: '邮件', link: '链接' } },
	}),
	label: text(FOOTER_LABEL_MAX).meta({ title: '名称', description: '悬停与读屏文字' }),
	labelI18n: localeStrings(FOOTER_LABEL_MAX),
	href,
})

const FooterGroup = z.object({
	title: text(FOOTER_GROUP_MAX).meta({ title: '栏目标题' }),
	titleI18n: localeStrings(FOOTER_GROUP_MAX),
	links: z
		.array(FooterLink)
		.min(1)
		.max(FOOTER_LINKS_MAX)
		.meta({
			title: '链接',
			'x-ui': { itemLabel: '链接', addLabel: '添加链接', defaultItem: { label: '', href: '/' } },
		}),
})

const notesI18nSchema = z
	.object(
		Object.fromEntries(
			SECONDARY_LOCALES.map((locale) => [
				locale.id,
				z
					.array(z.string().trim().max(FOOTER_NOTE_MAX))
					.max(FOOTER_NOTES_MAX)
					.default([])
					.meta({
						title: locale.label,
						'x-ui': { itemLabel: '附注', addLabel: '添加附注译文' },
					}),
			]),
		),
	)
	.prefault({})
	.meta({
		title: '附注多语言翻译',
		description: '按附注顺序填写，留空使用默认文字',
		'x-ui': { widget: 'locale-group' },
	})

/** What the site footer shows. All of it is optional. */
export const ForumFooterConfig = z.object({
	siteLinks: z.boolean().default(false).meta({ title: '显示「站内」栏' }),
	groups: z
		.array(FooterGroup)
		.max(8)
		.default([])
		.meta({
			title: '链接栏目',
			'x-ui': {
				itemLabel: '栏目',
				addLabel: '添加栏目',
				defaultItem: { title: '', links: [{ label: '', href: '/' }] },
			},
		}),
	icons: z
		.array(FooterIconLink)
		.max(FOOTER_LINKS_MAX)
		.default([])
		.meta({
			title: '图标链接',
			'x-ui': {
				itemLabel: '图标链接',
				addLabel: '添加图标链接',
				defaultItem: { icon: 'link', label: '', href: 'https://' },
			},
		}),
	notes: z
		.array(text(FOOTER_NOTE_MAX))
		.max(FOOTER_NOTES_MAX)
		.default([])
		.meta({
			title: '附注文字',
			description: '如版权、备案号',
			'x-ui': { itemLabel: '附注', addLabel: '添加附注' },
		}),
	notesI18n: notesI18nSchema,
})
export type ForumFooterConfig = z.infer<typeof ForumFooterConfig>

/**
 * Customises the site footer from its own settings: columns of text links, icon links and plain
 * notes. It hands them to Pluxum Core's footer registry as plain data, so no frontend code is
 * involved. A saved change restarts the plugin, which replaces them at once; stopping it
 * withdraws all of them.
 */
export class ForumFooterPlugin extends definePlugin({
	id: 'footer',
	inject: ['forum'],
	config: ForumFooterConfig,
}) {
	/** Registers what the config holds. An empty config registers nothing. */
	override setup(): void {
		const { siteLinks, groups, icons, notes, notesI18n } = this.ctx.config
		// One registry entry per column: a contribution has a single `group` title.
		for (const [index, group] of groups.entries()) {
			const groupI18n = pruneLocalizedStrings(group.titleI18n)
			this.forum.registerFooterLinks({
				id: `${FOOTER_CONTRIBUTOR_ID}-${index}`,
				group: group.title,
				...(groupI18n === undefined ? {} : { groupI18n }),
				links: group.links.map((link) => {
					const labelI18n = pruneLocalizedStrings(link.labelI18n)
					return labelI18n === undefined
						? { label: link.label, href: link.href }
						: { label: link.label, labelI18n, href: link.href }
				}),
			})
		}
		if (siteLinks || icons.length + notes.length > 0) {
			const cleanedNotesI18n = Object.fromEntries(
				Object.entries(notesI18n).filter(([, list]) => list.some((entry) => entry.trim() !== '')),
			)
			this.forum.registerFooterLinks({
				id: `${FOOTER_CONTRIBUTOR_ID}-extras`,
				icons: icons.map((icon) => {
					const labelI18n = pruneLocalizedStrings(icon.labelI18n)
					return labelI18n === undefined
						? { icon: icon.icon, label: icon.label, href: icon.href }
						: { icon: icon.icon, label: icon.label, labelI18n, href: icon.href }
				}),
				notes,
				...(Object.keys(cleanedNotesI18n).length === 0 ? {} : { notesI18n: cleanedNotesI18n }),
				siteLinks,
			})
		}
	}
}

export default ForumFooterPlugin

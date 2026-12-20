import { FOOTER_ICONS } from '@pluxum/domain'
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

const href = z
	.string()
	.trim()
	.refine(isFooterHref, '链接须是论坛内路径（/ 开头）、http(s) 地址或 mailto:/tel:/sms: 链接')
	.meta({
		title: '链接',
		description: '站内路径以 / 开头；http(s) 外链在新标签页打开；也支持 mailto:/tel:/sms:',
		'x-ui': { placeholder: '/c/general、https://… 或 mailto:…' },
	})

const label = text(FOOTER_LABEL_MAX).meta({ title: '文字' })

const FooterLink = z.object({ label, href })

const FooterIconLink = z.object({
	icon: z.enum(FOOTER_ICONS).meta({
		title: '图标',
		'x-ui': { enumLabels: { github: 'GitHub', rss: 'RSS', mail: '邮件', link: '链接' } },
	}),
	label: text(FOOTER_LABEL_MAX).meta({ title: '名称', description: '悬停提示和读屏文字' }),
	href,
})

const FooterGroup = z.object({
	title: text(FOOTER_GROUP_MAX).meta({ title: '栏目标题' }),
	links: z
		.array(FooterLink)
		.min(1)
		.max(FOOTER_LINKS_MAX)
		.meta({
			title: '链接',
			'x-ui': { itemLabel: '链接', addLabel: '添加链接', defaultItem: { label: '', href: '/' } },
		}),
})

/** What the site footer shows. All of it is optional. */
export const ForumFooterConfig = z.object({
	siteLinks: z
		.boolean()
		.default(false)
		.meta({ title: '显示「站内」栏', description: '在页脚最前面加一栏站内入口' }),
	groups: z
		.array(FooterGroup)
		.max(8)
		.default([])
		.meta({
			title: '链接栏目',
			description: '页脚的文字链接栏，每栏一个标题',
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
			description: '页脚右下角只显示图标的链接',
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
			description: '页脚底部的短句，例如版权声明、备案号、联系方式',
			'x-ui': { itemLabel: '附注', addLabel: '添加附注' },
		}),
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
		const { siteLinks, groups, icons, notes } = this.ctx.config
		// One registry entry per column: a contribution has a single `group` title.
		for (const [index, group] of groups.entries()) {
			this.forum.registerFooterLinks({
				id: `${FOOTER_CONTRIBUTOR_ID}-${index}`,
				group: group.title,
				links: group.links,
			})
		}
		if (siteLinks || icons.length + notes.length > 0) {
			this.forum.registerFooterLinks({
				id: `${FOOTER_CONTRIBUTOR_ID}-extras`,
				icons,
				notes,
				siteLinks,
			})
		}
	}
}

export default ForumFooterPlugin

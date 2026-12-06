import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const FooterStatus = v.pipe(
	v.object({
		siteLinks: v.pipe(v.boolean(), f.formMeta({ title: '站内入口栏' })),
		groups: v.pipe(v.number(), v.integer(), f.formMeta({ title: '链接栏目数' })),
		links: v.pipe(v.number(), v.integer(), f.formMeta({ title: '文字链接数' })),
		icons: v.pipe(v.number(), v.integer(), f.formMeta({ title: '图标链接数' })),
		notes: v.pipe(v.number(), v.integer(), f.formMeta({ title: '附注条数' })),
		groupTitles: v.pipe(v.array(v.string()), f.formMeta({ title: '栏目名称' })),
	}),
	f.formMeta({ title: '页脚状态' }),
)
export type FooterStatus = v.InferOutput<typeof FooterStatus>

export const FooterWorkbench = workbench.define(import.meta.url, {
	footer: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(FooterStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/footer',
			title: '页脚',
			icon: 'building',
			navigation: { label: '页脚', group: { id: 'forum-notify', label: '通知与触达' } },
			order: 20,
		},
	}),
})

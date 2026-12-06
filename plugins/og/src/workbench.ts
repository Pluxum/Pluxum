import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const OgStatus = v.pipe(
	v.object({
		fonts: v.pipe(v.number(), v.integer(), f.formMeta({ title: '已加载字体数' })),
		fontFamilies: v.pipe(v.array(v.string()), f.formMeta({ title: '字体族' })),
		cachedCards: v.pipe(v.number(), v.integer(), f.formMeta({ title: '已缓存卡片数' })),
		brandLogo: v.pipe(
			v.picklist(['custom', 'default']),
			f.formMeta({ title: '卡片标志' }),
			f.picklistMeta({ labels: { custom: '自定义 Logo', default: '默认标志' } }),
		),
	}),
	f.formMeta({ title: '分享卡片状态' }),
)
export type OgStatus = v.InferOutput<typeof OgStatus>

export const OgWorkbench = workbench.define(import.meta.url, {
	og: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(OgStatus),
			clearCache: workbench.action({ label: '清空卡片缓存' }),
		},
		placement: {
			kind: 'route',
			path: '/forum/og',
			title: '分享卡片',
			icon: 'typography',
			navigation: { label: '分享卡片', group: { id: 'forum-infra', label: '集成与基础设施' } },
			order: 30,
		},
	}),
})

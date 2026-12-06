import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const CacheStatus = v.pipe(
	v.object({
		listingTtlSeconds: v.pipe(v.number(), v.integer(), f.formMeta({ title: '列表缓存时间（秒）' })),
		renderedEntries: v.pipe(v.number(), v.integer(), f.formMeta({ title: '渲染结果上限条数' })),
	}),
	f.formMeta({ title: '缓存配置' }),
)
export type CacheStatus = v.InferOutput<typeof CacheStatus>

export const CacheWorkbench = workbench.define(import.meta.url, {
	cache: workbench.content({
		document: './cache-workbench.md',
		slots: {
			status: workbench.data(CacheStatus),
			clear: workbench.action({
				label: '清空缓存',
				confirm: '立即清空列表缓存与本进程已渲染正文缓存。继续吗？',
			}),
		},
		placement: {
			kind: 'route',
			path: '/forum/cache',
			title: '缓存',
			icon: 'settings',
			navigation: { label: '缓存', group: { id: 'forum-infra', label: '集成与基础设施' } },
			order: 150,
		},
	}),
})

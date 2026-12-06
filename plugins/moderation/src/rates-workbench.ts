import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const RatesStatus = v.pipe(
	v.object({
		threads: v.pipe(v.string(), f.formMeta({ title: '发主题限频' })),
		replies: v.pipe(v.string(), f.formMeta({ title: '回帖限频' })),
		edits: v.pipe(v.string(), f.formMeta({ title: '编辑限频' })),
		exemptStaff: v.pipe(v.boolean(), f.formMeta({ title: '豁免「不受写入限频」权限的持有者' })),
	}),
	f.formMeta({ title: '写入限频状态' }),
)
export type RatesStatus = v.InferOutput<typeof RatesStatus>

export const RatesWorkbench = workbench.define(import.meta.url, {
	rates: workbench.content({
		document: './rates-workbench.md',
		slots: {
			status: workbench.data(RatesStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/rates',
			title: '写入限频',
			icon: 'history',
			navigation: { label: '写入限频', group: { id: 'forum-core', label: '核心与治理' } },
			order: 140,
		},
	}),
})

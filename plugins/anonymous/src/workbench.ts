import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const AnonymousStatus = v.pipe(
	v.object({
		optInThreads: count('匿名树洞主题数'),
		aliasesAssigned: count('已生成匿名马甲数'),
	}),
	f.formMeta({ title: '匿名树洞' }),
)
export type AnonymousStatus = v.InferOutput<typeof AnonymousStatus>

export const AnonymousWorkbench = workbench.define(import.meta.url, {
	anonymous: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(AnonymousStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/anonymous',
			title: '匿名树洞',
			icon: 'shield-lock',
			navigation: { label: '匿名树洞', group: { id: 'forum', label: '论坛' } },
			order: 141,
		},
	}),
})

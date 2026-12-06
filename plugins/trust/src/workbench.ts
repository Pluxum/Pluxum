import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const TrustStatus = v.pipe(
	v.object({
		tl0: count('TL0 新手'),
		tl1: count('TL1 基本成员'),
		tl2: count('TL2 活跃成员'),
		tl3: count('TL3 核心成员'),
	}),
	f.formMeta({ title: '信任等级分布' }),
)
export type TrustStatus = v.InferOutput<typeof TrustStatus>

export const TrustWorkbench = workbench.define(import.meta.url, {
	trust: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(TrustStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/trust',
			title: '信任等级',
			icon: 'shield-lock',
			navigation: { label: '信任等级', group: { id: 'forum-core', label: '核心与治理' } },
			order: 136,
		},
	}),
})

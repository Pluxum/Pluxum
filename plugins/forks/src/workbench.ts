import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const ForksStatus = v.pipe(
	v.object({
		total: count('分叉主题总数'),
	}),
	f.formMeta({ title: '分叉新主题' }),
)
export type ForksStatus = v.InferOutput<typeof ForksStatus>

export const ForksWorkbench = workbench.define(import.meta.url, {
	forks: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(ForksStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/forks',
			title: '从某楼分叉',
			icon: 'plug-connected',
			navigation: { label: '从某楼分叉', group: { id: 'forum-content', label: '内容与互动' } },
			order: 134,
		},
	}),
})

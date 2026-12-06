import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const GraphStatus = v.pipe(
	v.object({
		quoteEdges: count('引用关系边数'),
		forkEdges: count('分叉关系边数'),
	}),
	f.formMeta({ title: '帖子关系图谱' }),
)
export type GraphStatus = v.InferOutput<typeof GraphStatus>

export const GraphWorkbench = workbench.define(import.meta.url, {
	graph: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(GraphStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/graph',
			title: '关系图谱',
			icon: 'plug-connected',
			navigation: { label: '关系图谱', group: { id: 'forum-content', label: '内容与互动' } },
			order: 142,
		},
	}),
})

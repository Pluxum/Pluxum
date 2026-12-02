import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const WikiStatus = v.pipe(
	v.object({
		wikiThreads: count('Wiki 协作主题数'),
	}),
	f.formMeta({ title: 'Wiki 楼' }),
)
export type WikiStatus = v.InferOutput<typeof WikiStatus>

export const WikiWorkbench = workbench.define(import.meta.url, {
	wiki: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(WikiStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/wiki',
			title: 'Wiki 楼',
			icon: 'text-recognition',
			navigation: { label: 'Wiki 楼', group: { id: 'forum', label: '论坛' } },
			order: 135,
		},
	}),
})

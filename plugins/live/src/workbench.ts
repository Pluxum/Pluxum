import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const LiveStatus = v.pipe(
	v.object({
		active: count('进行中的现场帖'),
		ended: count('已归档现场帖'),
	}),
	f.formMeta({ title: '现场帖' }),
)
export type LiveStatus = v.InferOutput<typeof LiveStatus>

export const LiveWorkbench = workbench.define(import.meta.url, {
	live: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(LiveStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/live',
			title: '现场帖',
			icon: 'message-chatbot',
			navigation: { label: '现场帖', group: { id: 'forum', label: '论坛' } },
			order: 138,
		},
	}),
})

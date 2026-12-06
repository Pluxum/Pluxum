import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const QuotesStatus = v.pipe(
	v.object({
		quotes: v.pipe(v.number(), v.integer(), f.formMeta({ title: '引用数' })),
		quotedThreads: v.pipe(v.number(), v.integer(), f.formMeta({ title: '被引用的帖子' })),
	}),
	f.formMeta({ title: '转发状态' }),
)
export type QuotesStatus = v.InferOutput<typeof QuotesStatus>

export const QuotesWorkbench = workbench.define(import.meta.url, {
	quotes: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(QuotesStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/quotes',
			title: '转发',
			icon: 'message-chatbot',
			navigation: { label: '转发', group: { id: 'forum-content', label: '内容与互动' } },
			order: 125,
		},
	}),
})

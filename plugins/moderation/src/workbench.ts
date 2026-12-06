import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const ModerationStatus = v.pipe(
	v.object({
		openReports: v.pipe(v.number(), v.integer(), f.formMeta({ title: '待处理举报' })),
		activeBans: v.pipe(v.number(), v.integer(), f.formMeta({ title: '生效封禁' })),
		blockedWords: v.pipe(v.number(), v.integer(), f.formMeta({ title: '屏蔽词数量' })),
		logs: v.pipe(v.number(), v.integer(), f.formMeta({ title: '审计日志条数' })),
	}),
	f.formMeta({ title: '内容审核状态' }),
)
export type ModerationStatus = v.InferOutput<typeof ModerationStatus>

export const ModerationWorkbench = workbench.define(import.meta.url, {
	moderation: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(ModerationStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/moderation',
			title: '内容审核',
			icon: 'shield-lock',
			navigation: { label: '内容审核', group: { id: 'forum-core', label: '核心与治理' } },
			order: 130,
		},
	}),
})

import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const AttachmentsStatus = v.pipe(
	v.object({
		bucketId: v.pipe(v.string(), f.formMeta({ title: '存储桶' })),
		attachmentMaxMiB: v.pipe(v.number(), f.formMeta({ title: '附件大小上限（MiB）' })),
		avatarMaxMiB: v.pipe(v.number(), f.formMeta({ title: '头像大小上限（MiB）' })),
		documentTypes: v.pipe(v.array(v.string()), f.formMeta({ title: '允许的文档类型' })),
		attachments: v.pipe(v.number(), v.integer(), f.formMeta({ title: '帖子附件数' })),
		avatars: v.pipe(v.number(), v.integer(), f.formMeta({ title: '已设头像用户数' })),
	}),
	f.formMeta({ title: '附件与头像状态' }),
)
export type AttachmentsStatus = v.InferOutput<typeof AttachmentsStatus>

export const AttachmentsWorkbench = workbench.define(import.meta.url, {
	attachments: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(AttachmentsStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/attachments',
			title: '附件与头像',
			icon: 'cloud-upload',
			navigation: { label: '附件与头像', group: { id: 'forum-infra', label: '集成与基础设施' } },
			order: 60,
		},
	}),
})

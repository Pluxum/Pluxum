import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const StorageBucketStatus = v.object({
	id: v.pipe(v.string(), f.formMeta({ title: '桶 ID' })),
	backend: v.pipe(
		v.picklist(['local', 'remote']),
		f.formMeta({ title: '后端' }),
		f.picklistMeta({ labels: { local: '本地目录', remote: 'S3 兼容服务' } }),
	),
	target: v.pipe(v.string(), f.formMeta({ title: '位置或 Endpoint' })),
	status: v.pipe(
		v.picklist(['ready', 'error']),
		f.formMeta({ title: '状态' }),
		f.picklistMeta({ labels: { ready: '正常', error: '凭据异常' } }),
	),
	error: v.pipe(v.nullable(v.string()), f.formMeta({ title: '异常信息' })),
})
export type StorageBucketStatus = v.InferOutput<typeof StorageBucketStatus>

const StorageStatus = v.pipe(
	v.object({
		count: v.pipe(v.number(), v.integer(), f.formMeta({ title: '存储桶数' })),
		buckets: v.pipe(v.array(StorageBucketStatus), f.formMeta({ title: '存储桶清单' })),
	}),
	f.formMeta({ title: '对象存储状态' }),
)
export type StorageStatus = v.InferOutput<typeof StorageStatus>

export const StorageWorkbench = workbench.define(import.meta.url, {
	storage: workbench.content({
		document: './storage-workbench.md',
		slots: {
			status: workbench.data(StorageStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/storage',
			title: '对象存储',
			icon: 'cloud-upload',
			navigation: { label: '对象存储', group: { id: 'forum-infra', label: '集成与基础设施' } },
			order: 170,
		},
	}),
})

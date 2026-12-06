import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const RedisConnectionStatus = v.object({
	id: v.pipe(v.string(), f.formMeta({ title: '连接 ID' })),
	database: v.pipe(v.number(), v.integer(), f.formMeta({ title: '数据库编号' })),
	state: v.pipe(
		v.picklist(['ready', 'reconnecting', 'closed']),
		f.formMeta({ title: '状态' }),
		f.picklistMeta({ labels: { ready: '已连接', reconnecting: '重连中', closed: '已断开' } }),
	),
})
export type RedisConnectionStatus = v.InferOutput<typeof RedisConnectionStatus>

const RedisStatus = v.pipe(
	v.object({
		count: v.pipe(v.number(), v.integer(), f.formMeta({ title: '连接数' })),
		connections: v.pipe(v.array(RedisConnectionStatus), f.formMeta({ title: '连接清单' })),
	}),
	f.formMeta({ title: 'Redis 连接状态' }),
)
export type RedisStatus = v.InferOutput<typeof RedisStatus>

export const RedisWorkbench = workbench.define(import.meta.url, {
	redis: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(RedisStatus),
			ping: workbench.action({ label: '检查连通性' }),
		},
		placement: {
			kind: 'route',
			path: '/forum/redis',
			title: 'Redis',
			icon: 'plug-connected',
			navigation: { label: 'Redis', group: { id: 'forum-infra', label: '集成与基础设施' } },
			order: 160,
		},
	}),
})

import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const FeaturesStatus = v.pipe(
	v.object({ on: v.pipe(v.array(v.string()), f.formMeta({ title: '运行中' })) }),
	f.formMeta({ title: '功能' }),
)
export type FeaturesStatus = v.InferOutput<typeof FeaturesStatus>

const PollsStatus = v.pipe(
	v.object({ polls: count('投票数'), votes: count('选票数') }),
	f.formMeta({ title: '投票' }),
)
export type PollsStatus = v.InferOutput<typeof PollsStatus>

const WikiStatus = v.pipe(
	v.object({ wikiThreads: count('Wiki 主题数') }),
	f.formMeta({ title: 'Wiki 楼' }),
)
export type WikiStatus = v.InferOutput<typeof WikiStatus>

const LiveStatus = v.pipe(
	v.object({ active: count('进行中'), ended: count('已归档') }),
	f.formMeta({ title: '现场帖' }),
)
export type LiveStatus = v.InferOutput<typeof LiveStatus>

const ScheduleStatus = v.pipe(
	v.object({ pendingPosts: count('待发布定时帖'), lockedCapsules: count('未解封时间胶囊') }),
	f.formMeta({ title: '定时与时间胶囊' }),
)
export type ScheduleStatus = v.InferOutput<typeof ScheduleStatus>

const AnonymousStatus = v.pipe(
	v.object({ optInThreads: count('树洞主题数'), aliasesAssigned: count('已生成马甲数') }),
	f.formMeta({ title: '树洞马甲' }),
)
export type AnonymousStatus = v.InferOutput<typeof AnonymousStatus>

export const ModesWorkbench = workbench.define(import.meta.url, {
	modes: workbench.content({
		document: './workbench.md',
		slots: {
			features: workbench.data(FeaturesStatus),
			polls: workbench.data(PollsStatus),
			wiki: workbench.data(WikiStatus),
			live: workbench.data(LiveStatus),
			schedule: workbench.data(ScheduleStatus),
			tickNow: workbench.action({ label: '立即检查到期队列' }),
			anonymous: workbench.data(AnonymousStatus),
		},
		placement: {
			kind: 'route',
			path: '/forum/modes',
			title: '帖子玩法',
			icon: 'typography',
			navigation: { label: '帖子玩法', group: { id: 'forum-content', label: '内容与互动' } },
			order: 128,
		},
	}),
})

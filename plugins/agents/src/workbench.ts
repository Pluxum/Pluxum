import { workbench } from '@pluxel/workbench'
import * as v from 'valibot'
import * as f from 'valibot-form'

const count = (title: string) => v.pipe(v.number(), v.integer(), f.formMeta({ title }))

const AgentsStatus = v.pipe(
	v.object({
		bots: count('Bot 账号数量'),
		activeTokens: count('有效访问令牌'),
		webhooks: count('Webhook 订阅数'),
		hasLlmKey: v.pipe(v.boolean(), f.formMeta({ title: '已配置 LLM API Key' })),
		lastLlmError: v.pipe(v.string(), f.formMeta({ title: '最近一次 LLM 失败' })),
	}),
	f.formMeta({ title: 'AI 与 Agent API' }),
)
export type AgentsStatus = v.InferOutput<typeof AgentsStatus>

const ApiKeyInput = v.object({
	apiKey: v.pipe(
		v.string(),
		v.minLength(1),
		v.maxLength(512),
		f.formMeta({ title: 'OpenAI 兼容 API Key', description: '安全写入 Vault，不回显' }),
		f.stringMeta({ control: 'password' }),
	),
})

export const AgentsWorkbench = workbench.define(import.meta.url, {
	agents: workbench.content({
		document: './workbench.md',
		slots: {
			status: workbench.data(AgentsStatus),
			setApiKey: workbench.action({ label: '设置 LLM API Key', input: ApiKeyInput }),
			clearApiKey: workbench.action({
				label: '清除 LLM API Key',
				confirm: '清除后 AI 翻译将暂不可用，AI 摘要回退为自动抽取要点。继续吗？',
			}),
		},
		placement: {
			kind: 'route',
			path: '/forum/agents',
			title: 'Agent / AI',
			icon: 'test-pipe',
			navigation: { label: 'Agent / AI', group: { id: 'forum-infra', label: '集成与基础设施' } },
			order: 145,
		},
	}),
})

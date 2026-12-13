import type { PostAdmitEvent, PostAdmitRejection } from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import { failure } from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { z } from 'zod'

export const RATES_POST_HOOK_ID = 'forum-rates.writes'

const MAX_LIMIT = 10_000
const MAX_WINDOW_MINUTES = 7 * 24 * 60

const Window = (title: string, description: string, limit: number, minutes: number) =>
	z
		.object({
			limit: z
				.number()
				.int()
				.min(0)
				.max(MAX_LIMIT)
				.default(limit)
				.meta({ title: '次数', description: '0 表示不限制' }),
			minutes: z
				.number()
				.int()
				.min(1)
				.max(MAX_WINDOW_MINUTES)
				.default(minutes)
				.meta({ title: '时间窗口（分钟）' }),
		})
		.prefault({})
		.meta({ title, description })

/** How often one account may write. Every limit counts per account, in a sliding window. */
export const ForumRatesConfig = z.object({
	threads: Window('发主题', '每个账号在时间窗口内最多发几个主题。', 5, 10),
	replies: Window('回帖', '每个账号在时间窗口内最多回几次帖。', 20, 10),
	edits: Window('编辑', '每个账号在时间窗口内最多编辑几次帖子或标题。', 30, 10),
	exemptStaff: z
		.boolean()
		.default(true)
		.meta({
			title: '豁免「不受写入限频」权限的持有者',
			description: '默认版主和管理员持有；关闭后，所有账号使用同样的限制',
			'x-ui': { widget: 'switch' },
		}),
})
export type ForumRatesConfig = z.infer<typeof ForumRatesConfig>

type Bucket = 'threads' | 'replies' | 'edits'

const BUCKET_OF: Readonly<Record<PostAdmitEvent['kind'], Bucket>> = {
	'thread.create': 'threads',
	'post.create': 'replies',
	'thread.update': 'edits',
	'post.update': 'edits',
}

/** "30 秒" / "5 分钟" / "2 小时", rounded up. */
export function waitText(ms: number): string {
	const seconds = Math.max(1, Math.ceil(ms / 1000))
	if (seconds < 60) return `${seconds} 秒`
	const minutes = Math.ceil(seconds / 60)
	if (minutes < 60) return `${minutes} 分钟`
	return `${Math.ceil(minutes / 60)} 小时`
}

/** Lets its holders write without the rate limits (while `exemptStaff` is on). */
const RATE_EXEMPT = 'rates.exempt'

/**
 * Limits how often an account writes: threads, replies and edits each have their own sliding
 * window, set in `/admin`. It plugs into Pluxum Core's `postHooks` admission stage, so a refused
 * write answers 429 with how long to wait. Counts live in `ctx.rates` (Redis in production), so
 * they hold across restarts of this plugin. Stopping it lifts every limit.
 */
export class ForumRatesPlugin extends definePlugin({
	id: 'rates',
	inject: ['forum'],
	config: ForumRatesConfig,
}) {
	override setup(): void {
		const forum: ForumApi = this.forum
		this.ctx.onConfigChange(() => {})
		forum.registerPermissions({
			id: 'forum-rates',
			label: '写入限频',
			nodes: [
				{
					node: RATE_EXEMPT,
					label: '不受写入限频',
					description: '仅在限频设置里开启「豁免」时生效',
					default: 'moderator',
				},
			],
		})
		forum.registerPostHook({
			id: RATES_POST_HOOK_ID,
			admit: (event) => this.admit(event),
		})
	}

	private async admit(event: PostAdmitEvent): Promise<PostAdmitRejection | undefined> {
		const { principal } = event
		if (principal.userId === null) return undefined
		const config = this.ctx.config
		if (config.exemptStaff && this.forum.can(principal, RATE_EXEMPT)) return undefined
		const bucket = BUCKET_OF[event.kind]
		const { limit, minutes } = config[bucket]
		if (limit === 0) return undefined
		// Include the policy in the key so a changed limit starts a fresh count immediately.
		const decision = await this.ctx.rates.consume(
			`${bucket}-${limit}-per-${minutes}m:${principal.userId}`,
			limit,
			minutes * 60_000,
		)
		if (decision.allowed) return undefined
		return failure('rate_limited', 'rate.limited', {
			bucket,
			seconds: Math.max(1, Math.ceil(decision.retryAfterMs / 1000)),
		})
	}
}

import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import {
	Activity,
	Database,
	HardDrive,
	Mail,
	Play,
	RefreshCw,
	RotateCw,
	Search,
	Server,
	ShieldAlert,
	Sparkles,
	Timer,
	Trash2,
	Wrench,
	type LucideIcon,
} from 'lucide-react'
import { useState } from 'react'
import { data, useRevalidator } from 'react-router'

import type { Route } from './+types/admin-ops'
import { StageLink } from '../components/stage/stage'
import { Button, Notice, Panel, SectionLabel, Tag, type TagTone } from '@pluxum/ui'
import {
	ADMIN_OPS_COMPONENT_KEYS,
	fetchAdminRuntimeJson,
	isPlainObject,
	mutateAdminRuntimeJson,
	resolveAdminOpsActions,
	type AdminOpsActionKey,
	type AdminOpsComponentKey,
	type AdminOpsComponentStatus,
	type AdminOpsResponse,
} from '../lib/admin-p4'

const COMPONENT_LABELS: Readonly<Record<AdminOpsComponentKey, MessageDescriptor>> = {
	db: msg`数据库`,
	redis: msg`Redis`,
	cache: msg`缓存`,
	storage: msg`存储`,
	jobs: msg`任务队列`,
	workers: msg`Worker 池`,
}

const OPS_ACTION_META: Readonly<
	Record<
		AdminOpsActionKey,
		{ label: MessageDescriptor; description: MessageDescriptor; icon: LucideIcon }
	>
> = {
	'redis-ping': {
		label: msg`Redis 连通性检查`,
		description: msg`向 Redis / Valkey 发送 ping 探测，检查连接状态与响应延迟。`,
		icon: Activity,
	},
	'search-reindex': {
		label: msg`重建搜索索引`,
		description: msg`重新同步主题与帖子的全文搜索索引数据。`,
		icon: Search,
	},
	'og-cache-clear': {
		label: msg`清空 OG 缓存`,
		description: msg`清除已生成的 Open Graph 分享图缓存文件。`,
		icon: Trash2,
	},
	'mail-test': {
		label: msg`发送测试邮件`,
		description: msg`向当前管理员发送测试邮件，验证 SMTP 投递链路是否正常。`,
		icon: Mail,
	},
	'bounty-expire': {
		label: msg`退回过期悬赏`,
		description: msg`立即结算已过期且未采纳的悬赏并退回对应积分。`,
		icon: Sparkles,
	},
	'digest-send': {
		label: msg`立即发送周报`,
		description: msg`立即触发一次社区周报生成与邮件投递任务。`,
		icon: Server,
	},
	'jobs-run-scheduled': {
		label: msg`立即执行定时任务`,
		description: msg`唤醒调度器并立即执行当前待触发的定时后台任务。`,
		icon: Timer,
	},
}

interface ActionFeedback {
	readonly tone: 'success' | 'warning' | 'danger' | 'info'
	readonly message: string
	readonly sudoRequired?: boolean
}

function statusTone(status: string | undefined): TagTone {
	if (status === 'ok' || status === 'healthy') return 'success'
	if (status === 'degraded' || status === 'warning') return 'warning'
	if (status === 'error' || status === 'down') return 'danger'
	return 'neutral'
}

function componentIcon(key: string): LucideIcon {
	if (key === 'db') return Database
	if (key === 'storage') return HardDrive
	if (key === 'jobs' || key === 'workers') return Server
	return Activity
}

function summarizeActionResult(payload: unknown): string | undefined {
	if (typeof payload === 'string' && payload.trim() !== '') return payload.trim()
	if (!isPlainObject(payload)) return undefined
	if (typeof payload.message === 'string' && payload.message.trim() !== '') {
		return payload.message.trim()
	}
	if (typeof payload.detail === 'string' && payload.detail.trim() !== '') {
		return payload.detail.trim()
	}
	return undefined
}

export async function loader({ request }: Route.LoaderArgs) {
	const result = await fetchAdminRuntimeJson<AdminOpsResponse>(request, '/admin/ops')
	if (!result.ok && result.available && (result.status === 401 || result.status === 403)) {
		throw data(result.message, { status: result.status })
	}
	return {
		available: result.ok,
		error: !result.ok && result.available ? result.message : undefined,
		ops: result.ok ? result.value : null,
	}
}

export interface AdminOpsViewProps {
	readonly available: boolean
	readonly error?: string
	readonly ops: AdminOpsResponse | null
}

export default function AdminOpsRoute({ loaderData }: Route.ComponentProps) {
	return (
		<AdminOpsView available={loaderData.available} error={loaderData.error} ops={loaderData.ops} />
	)
}

export function AdminOpsView({ available, error, ops }: AdminOpsViewProps) {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const [pendingKey, setPendingKey] = useState<string | null>(null)
	const [feedbackByKey, setFeedbackByKey] = useState<Record<string, ActionFeedback>>({})

	const actions = resolveAdminOpsActions(ops?.availableActions)
	const availableActionCount = actions.filter((item) => item.available).length
	const components = ops?.components ?? {}
	const extraComponentKeys = Object.keys(components).filter(
		(key) => !ADMIN_OPS_COMPONENT_KEYS.some((known) => known === key),
	)
	const componentEntries: ReadonlyArray<readonly [string, AdminOpsComponentStatus | undefined]> = [
		...ADMIN_OPS_COMPONENT_KEYS,
		...extraComponentKeys,
	].map((key) => [key, components[key]])

	const runAction = async (key: AdminOpsActionKey, endpoint: string) => {
		setPendingKey(key)
		setFeedbackByKey((prev) => {
			if (!(key in prev)) return prev
			const next = { ...prev }
			delete next[key]
			return next
		})
		const result = await mutateAdminRuntimeJson<unknown>(endpoint, { method: 'POST' })
		setPendingKey(null)
		if (!result.ok) {
			if (result.sudoRequired) {
				setFeedbackByKey((prev) => ({
					...prev,
					[key]: {
						tone: 'warning',
						sudoRequired: true,
						message: t`需要重新验证身份后才能执行此操作：${result.message}`,
					},
				}))
				return
			}
			if (result.unavailable) {
				setFeedbackByKey((prev) => ({
					...prev,
					[key]: {
						tone: 'info',
						message: t`该运维操作接口暂未接入（/api/forum${endpoint}）。`,
					},
				}))
				return
			}
			setFeedbackByKey((prev) => ({
				...prev,
				[key]: {
					tone: 'danger',
					message: t`执行失败：${result.message}`,
				},
			}))
			return
		}
		const summary = summarizeActionResult(result.data)
		setFeedbackByKey((prev) => ({
			...prev,
			[key]: {
				tone: 'success',
				message: summary !== undefined ? t`执行成功：${summary}` : t`执行成功`,
			},
		}))
		await revalidator.revalidate()
	}

	const labelOfComponent = (key: string): string => {
		if (key in COMPONENT_LABELS) {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- guarded by key in COMPONENT_LABELS
			return i18n._(COMPONENT_LABELS[key as AdminOpsComponentKey])
		}
		return key
	}

	return (
		<div className="flex flex-col gap-8">
			{ops?.safeMode === true && (
				<Notice tone="warning" icon={ShieldAlert}>
					<p className="font-bold">
						<Trans>安全模式已启用</Trans>
					</p>
					<p className="text-meta">
						<Trans>部分后台维护任务与非核心插件能力当前已受限。</Trans>
					</p>
				</Notice>
			)}

			{ops?.restartSuggested === true && (
				<Notice tone="warning" icon={RotateCw}>
					<p className="font-bold">
						<Trans>建议重启服务</Trans>
					</p>
					<p className="text-meta">
						<Trans>
							运行时检测到需要重启才能完全生效的插件或配置变更，请在方便时安排重启单进程服务。
						</Trans>
					</p>
				</Notice>
			)}

			{!available && (
				<Notice tone="info" icon={Wrench}>
					{error !== undefined
						? t`运维状态接口暂时返回错误：${error}。`
						: t`运维状态接口（/api/forum/admin/ops）暂未接入。接入后将在此处实时显示组件状态并解锁已注册的运维操作。`}
				</Notice>
			)}

			<section>
				<SectionLabel
					actions={
						<Button
							type="button"
							size="sm"
							tone="ghost"
							isPending={revalidator.state === 'loading'}
							onPress={() => void revalidator.revalidate()}
						>
							<RefreshCw aria-hidden size={14} />
							<Trans>刷新</Trans>
						</Button>
					}
				>
					<Trans>运行摘要</Trans>
				</SectionLabel>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<Panel className="border-line-soft flex flex-col gap-1 border p-4">
						<span className="text-ink-faint text-meta">
							<Trans>整体状态</Trans>
						</span>
						<div className="mt-1">
							<Tag tone={statusTone(ops?.status)}>
								{ops?.status === 'ok' || ops?.status === 'healthy'
									? t`正常`
									: ops?.status === 'degraded'
										? t`降级`
										: ops?.status === 'error'
											? t`异常`
											: t`未知`}
							</Tag>
						</div>
					</Panel>
					<Panel className="border-line-soft flex flex-col gap-1 border p-4">
						<span className="text-ink-faint text-meta">
							<Trans>版本</Trans>
						</span>
						<span className="text-ink-strong font-mono text-heading font-bold">
							{ops?.version ?? '—'}
						</span>
					</Panel>
					<Panel className="border-line-soft flex flex-col gap-1 border p-4">
						<span className="text-ink-faint text-meta">
							<Trans>安全模式</Trans>
						</span>
						<div className="mt-1">
							<Tag tone={ops?.safeMode === true ? 'warning' : 'neutral'}>
								{ops ? (ops.safeMode ? t`已启用` : t`未启用`) : t`未知`}
							</Tag>
						</div>
					</Panel>
					<Panel className="border-line-soft flex flex-col gap-1 border p-4">
						<span className="text-ink-faint text-meta">
							<Trans>已接入操作</Trans>
						</span>
						<span className="text-ink-strong font-mono text-heading font-bold tabular-nums">
							{availableActionCount} / {actions.length}
						</span>
					</Panel>
				</div>
			</section>

			<section>
				<SectionLabel>
					<Trans>组件状态</Trans>
				</SectionLabel>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
					{componentEntries.map(([key, info]) => {
						const Icon = componentIcon(key)
						const statusTag: { tone: TagTone; label: string } =
							info === undefined
								? { tone: 'neutral', label: t`暂未上报` }
								: info.status === 'fallback'
									? { tone: 'warning', label: t`降级` }
									: info.available
										? { tone: 'success', label: t`可用` }
										: { tone: 'danger', label: t`不可用` }
						return (
							<Panel key={key} className="border-line-soft flex flex-col gap-2 border p-4">
								<div className="flex items-center justify-between gap-2">
									<div className="flex items-center gap-2">
										<Icon aria-hidden size={15} className="text-ink-weak" />
										<span className="text-ink-strong font-bold">{labelOfComponent(key)}</span>
										<span className="text-ink-faint font-mono text-micro">{key}</span>
									</div>
									<Tag tone={statusTag.tone}>{statusTag.label}</Tag>
								</div>
								<p className="text-ink-weak text-meta">
									{info?.detail !== undefined && info.detail !== ''
										? info.detail
										: available
											? info === undefined
												? t`后端未返回该组件状态。`
												: info.status === 'fallback'
													? t`当前以兼容或降级模式运行。`
													: info.available
														? t`运行正常。`
														: t`当前不可用，请检查服务日志与连接配置。`
											: t`等待 /api/forum/admin/ops 返回实时组件状态。`}
								</p>
							</Panel>
						)
					})}
				</div>
			</section>

			<section>
				<SectionLabel>
					<Trans>运维操作</Trans>
				</SectionLabel>
				<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
					{actions.map((action) => {
						const meta = OPS_ACTION_META[action.key]
						const Icon = meta.icon
						const feedback = feedbackByKey[action.key]
						const pending = pendingKey === action.key
						return (
							<Panel key={action.key} className="border-line-soft flex flex-col gap-3 border p-4">
								<div className="flex items-start justify-between gap-3">
									<div className="flex min-w-0 flex-col gap-1">
										<div className="flex flex-wrap items-center gap-2">
											<Icon aria-hidden size={15} className="text-ink-weak shrink-0" />
											<span className="text-ink-strong font-bold">{i18n._(meta.label)}</span>
											{!action.available && <Tag tone="neutral">{t`暂未接入`}</Tag>}
										</div>
										<p className="text-ink-weak text-meta">{i18n._(meta.description)}</p>
										<span className="text-ink-faint font-mono text-micro">{action.key}</span>
									</div>
									<Button
										type="button"
										size="sm"
										tone={action.available ? 'secondary' : 'ghost'}
										isPending={pending}
										isDisabled={!action.available || (pendingKey !== null && !pending)}
										onPress={() => void runAction(action.key, action.endpoint)}
									>
										{action.available ? (
											<>
												<Play aria-hidden size={13} />
												<Trans>执行</Trans>
											</>
										) : (
											<Trans>暂未接入</Trans>
										)}
									</Button>
								</div>
								{feedback && (
									<Notice
										tone={feedback.tone}
										icon={feedback.sudoRequired ? ShieldAlert : undefined}
									>
										<div className="flex flex-wrap items-center justify-between gap-2">
											<span className="text-meta">{feedback.message}</span>
											{feedback.sudoRequired && (
												<StageLink
													to="/admin/plugins"
													className="text-ink-strong text-meta font-bold underline"
												>
													<Trans>前往验证身份</Trans>
												</StageLink>
											)}
										</div>
									</Notice>
								)}
							</Panel>
						)
					})}
				</div>
			</section>
		</div>
	)
}

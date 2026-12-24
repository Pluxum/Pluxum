import type { I18n, MessageDescriptor } from '@lingui/core'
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
import { Button, ConfirmDialog, Notice, Panel, SectionLabel, Tag, type TagTone } from '@pluxum/ui'
import { ADMIN_COMPONENT_LABELS, adminHealthTone } from '../lib/admin-catalog'
import {
	ADMIN_OPS_COMPONENT_KEYS,
	describeAdminRuntimeError,
	fetchAdminRuntimeJson,
	isPlainObject,
	mutateAdminRuntimeJson,
	resolveAdminOpsActions,
	type AdminOpsActionKey,
	type AdminOpsComponentKey,
	type AdminOpsComponentStatus,
	type AdminOpsResponse,
} from '../lib/admin-p4'

const OPS_ACTION_META: Readonly<
	Record<
		AdminOpsActionKey,
		{ label: MessageDescriptor; description?: MessageDescriptor; icon: LucideIcon }
	>
> = {
	'redis-ping': {
		label: msg`Redis 连通性检查`,
		description: msg`探测连接与延迟`,
		icon: Activity,
	},
	'search-reindex': {
		label: msg`重建搜索索引`,
		icon: Search,
	},
	'og-cache-clear': {
		label: msg`清空 OG 缓存`,
		icon: Trash2,
	},
	'mail-test': {
		label: msg`发送测试邮件`,
		description: msg`发至当前管理员邮箱`,
		icon: Mail,
	},
	'bounty-expire': {
		label: msg`退回过期悬赏`,
		description: msg`结算过期悬赏并退积分`,
		icon: Sparkles,
	},
	'digest-send': {
		label: msg`立即发送摘要邮件`,
		icon: Server,
	},
	'jobs-run-scheduled': {
		label: msg`立即执行定时任务`,
		description: msg`发布到期的定时帖，解锁到期的时间胶囊`,
		icon: Timer,
	},
	recount: {
		label: msg`重算计数`,
		description: msg`按实际帖子重新统计主题回复数与版块主题数`,
		icon: RefreshCw,
	},
}

const CONFIRM_ACTIONS: ReadonlySet<AdminOpsActionKey> = new Set([
	'digest-send',
	'search-reindex',
	'recount',
])

interface ActionFeedback {
	readonly tone: 'success' | 'warning' | 'danger' | 'info'
	readonly message: string
}

function componentIcon(key: string): LucideIcon {
	if (key === 'db') return Database
	if (key === 'storage') return HardDrive
	if (key === 'jobs' || key === 'workers') return Server
	return Activity
}

/** What an action reported (`{ ok, action, result }`), in the reader's language. */
export function describeOpsResult(
	key: AdminOpsActionKey,
	payload: unknown,
	i18n: I18n,
): string | undefined {
	const result = isPlainObject(payload) ? payload.result : undefined
	if (!isPlainObject(result)) return undefined
	const count = (name: string) => Number(result[name] ?? 0)
	switch (key) {
		case 'redis-ping': {
			const connections = Array.isArray(result.connections) ? result.connections : []
			return connections
				.filter(isPlainObject)
				.map(({ id, latencyMs }) => `${String(id)} ${String(latencyMs)} ms`)
				.join(i18n._(msg`、`))
		}
		case 'search-reindex': {
			const indexed = count('indexed')
			return i18n._(msg`已索引 ${indexed} 条`)
		}
		case 'og-cache-clear': {
			const cleared = count('cleared')
			return i18n._(msg`已清空 ${cleared} 张`)
		}
		case 'mail-test': {
			const to = String(result.to)
			return i18n._(msg`已发送至 ${to}`)
		}
		case 'bounty-expire': {
			const refunded = count('refunded')
			return i18n._(msg`已退回 ${refunded} 个`)
		}
		case 'digest-send': {
			const sent = count('sent')
			const skipped = count('skipped')
			return i18n._(msg`已发送 ${sent} 封，跳过 ${skipped} 人`)
		}
		case 'jobs-run-scheduled': {
			const published = count('published')
			const unlocked = count('unlocked')
			return i18n._(msg`已发布 ${published} 个，已解锁 ${unlocked} 个`)
		}
		case 'recount': {
			const threads = count('threads')
			const categories = count('categories')
			return i18n._(msg`已修正 ${threads} 个主题、${categories} 个版块`)
		}
		default:
			return undefined
	}
}

export async function loader({ request }: Route.LoaderArgs) {
	const result = await fetchAdminRuntimeJson<AdminOpsResponse>(request, '/admin/ops')
	if (!result.ok && result.available && (result.status === 401 || result.status === 403)) {
		throw data(result.message, { status: result.status })
	}
	return {
		available: result.ok,
		error: !result.ok ? (result.available ? result.message : `HTTP ${result.status}`) : undefined,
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
	const [confirmAction, setConfirmAction] = useState<{
		readonly key: AdminOpsActionKey
		readonly endpoint: string
	} | null>(null)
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
			setFeedbackByKey((prev) => ({
				...prev,
				[key]: {
					tone: 'danger',
					message: t`执行失败：${describeAdminRuntimeError(i18n, result)}`,
				},
			}))
			return
		}
		const summary = describeOpsResult(key, result.data, i18n)
		setFeedbackByKey((prev) => ({
			...prev,
			[key]: {
				tone: 'success',
				message: summary ? t`执行成功：${summary}` : t`执行成功`,
			},
		}))
		await revalidator.revalidate()
	}

	const labelOfComponent = (key: string): string => {
		if (key in ADMIN_COMPONENT_LABELS) {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- guarded by key in ADMIN_COMPONENT_LABELS
			return i18n._(ADMIN_COMPONENT_LABELS[key as AdminOpsComponentKey])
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
						<Trans>维护任务与非核心插件已受限</Trans>
					</p>
				</Notice>
			)}

			{ops?.restartSuggested === true && (
				<Notice tone="warning" icon={RotateCw}>
					<p className="font-bold">
						<Trans>建议重启服务</Trans>
					</p>
					<p className="text-meta">
						<Trans>存在需重启生效的变更</Trans>
					</p>
				</Notice>
			)}

			{!available && (
				<Notice tone="danger" icon={Wrench}>
					{t`运维状态加载失败：${error ?? 'HTTP 404'}`}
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
							<Tag tone={adminHealthTone(ops?.status)}>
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
								{info?.detail !== undefined && info.detail !== '' && (
									<p className="text-ink-weak text-meta">{info.detail}</p>
								)}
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
										{meta.description && (
											<p className="text-ink-weak text-meta">{i18n._(meta.description)}</p>
										)}
										<span className="text-ink-faint font-mono text-micro">{action.key}</span>
									</div>
									<Button
										type="button"
										size="sm"
										tone={action.available ? 'secondary' : 'ghost'}
										isPending={pending}
										isDisabled={!action.available || (pendingKey !== null && !pending)}
										onPress={() => {
											if (CONFIRM_ACTIONS.has(action.key)) {
												setConfirmAction({ key: action.key, endpoint: action.endpoint })
												return
											}
											void runAction(action.key, action.endpoint)
										}}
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
									<Notice tone={feedback.tone}>
										<span className="text-meta">{feedback.message}</span>
									</Notice>
								)}
							</Panel>
						)
					})}
				</div>
			</section>

			<ConfirmDialog
				isOpen={confirmAction !== null}
				onOpenChange={(open) => {
					if (!open) setConfirmAction(null)
				}}
				title={
					confirmAction
						? t`确认执行「${i18n._(OPS_ACTION_META[confirmAction.key].label)}」？`
						: t`确认执行操作？`
				}
				body={
					confirmAction?.key === 'digest-send'
						? t`将立即向离开一段时间、且有新内容可看的订阅用户发送摘要邮件，发出后无法撤回。`
						: confirmAction?.key === 'search-reindex'
							? t`将重建全站搜索索引，期间可能增加数据库负载。`
							: t`将重新统计主题与版块计数，期间可能产生短暂查询压力。`
				}
				confirmLabel={t`确认执行`}
				confirmTone={confirmAction?.key === 'digest-send' ? 'danger' : 'primary'}
				onConfirm={async () => {
					if (!confirmAction) return
					const { key, endpoint } = confirmAction
					setConfirmAction(null)
					await runAction(key, endpoint)
				}}
			/>
		</div>
	)
}

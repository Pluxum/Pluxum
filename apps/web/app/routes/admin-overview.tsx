import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { Activity, FileClock, Puzzle, RotateCw, ShieldAlert, Wrench } from 'lucide-react'
import { data } from 'react-router'

import type { Route } from './+types/admin-overview'
import { StageLink } from '../components/stage/stage'
import { EmptyState, Notice, Panel, SectionLabel, Tag, Timestamp, type TagTone } from '@pluxum/ui'
import {
	ADMIN_OPS_COMPONENT_KEYS,
	countPluginsByStatus,
	fetchAdminRuntimeJson,
	formatUptime,
	summarizeAuditDetail,
	type AdminOpsComponentKey,
	type AdminOpsComponentStatus,
	type AdminOverviewResponse,
	type AdminPluginsResponse,
} from '../lib/admin-p4'

const COMPONENT_LABELS: Readonly<Record<AdminOpsComponentKey, MessageDescriptor>> = {
	db: msg`数据库`,
	redis: msg`Redis`,
	cache: msg`缓存`,
	storage: msg`存储`,
	jobs: msg`任务队列`,
	workers: msg`Worker 池`,
}

export async function loader({ request }: Route.LoaderArgs) {
	const [pluginsResult, overviewResult] = await Promise.all([
		fetchAdminRuntimeJson<AdminPluginsResponse>(request, '/admin/plugins'),
		fetchAdminRuntimeJson<AdminOverviewResponse>(request, '/admin/overview'),
	])
	if (
		!pluginsResult.ok &&
		pluginsResult.available &&
		(pluginsResult.status === 401 || pluginsResult.status === 403)
	) {
		throw data(pluginsResult.message, { status: pluginsResult.status })
	}
	if (
		!overviewResult.ok &&
		overviewResult.available &&
		(overviewResult.status === 401 || overviewResult.status === 403)
	) {
		throw data(overviewResult.message, { status: overviewResult.status })
	}

	return {
		pluginsAvailable: pluginsResult.ok,
		pluginsError: !pluginsResult.ok && pluginsResult.available ? pluginsResult.message : undefined,
		plugins: pluginsResult.ok ? pluginsResult.value : null,
		overviewAvailable: overviewResult.ok,
		overviewError:
			!overviewResult.ok && overviewResult.available ? overviewResult.message : undefined,
		overview: overviewResult.ok ? overviewResult.value : null,
	}
}

function healthTone(status: string | undefined): TagTone {
	if (status === 'ok' || status === 'healthy') return 'success'
	if (status === 'degraded' || status === 'warning') return 'warning'
	if (status === 'error' || status === 'down') return 'danger'
	return 'neutral'
}

function componentTone(info: AdminOpsComponentStatus): TagTone {
	if (info.status === 'fallback') return 'warning'
	if (info.available) return 'success'
	return 'danger'
}

function formatMs(value: number | undefined): string {
	if (value === undefined || !Number.isFinite(value)) return '—'
	return `${value.toFixed(1)} ms`
}

export interface AdminOverviewViewProps {
	readonly pluginsAvailable: boolean
	readonly pluginsError?: string
	readonly plugins: AdminPluginsResponse | null
	readonly overviewAvailable: boolean
	readonly overviewError?: string
	readonly overview: AdminOverviewResponse | null
}

export default function AdminOverviewRoute({ loaderData }: Route.ComponentProps) {
	return (
		<AdminOverviewView
			pluginsAvailable={loaderData.pluginsAvailable}
			pluginsError={loaderData.pluginsError}
			plugins={loaderData.plugins}
			overviewAvailable={loaderData.overviewAvailable}
			overviewError={loaderData.overviewError}
			overview={loaderData.overview}
		/>
	)
}

export function AdminOverviewView({
	pluginsAvailable,
	pluginsError,
	plugins,
	overviewAvailable,
	overviewError,
	overview,
}: AdminOverviewViewProps) {
	const { t, i18n } = useLingui()
	const pluginList = plugins?.plugins ?? []
	const counts = countPluginsByStatus(pluginList)
	const safeMode = overview?.safeMode === true || plugins?.safeMode === true
	const restartSuggested = overview?.restartSuggested === true || plugins?.restartSuggested === true
	const epoch = overview?.epoch ?? plugins?.epoch
	const health = overview?.health
	const eventLoop = overview?.eventLoop
	const slowPlugins = overview?.slowPlugins ?? []
	const recentAudit = overview?.recentAudit ?? []
	const components = overview?.components
	const extraComponentKeys = components
		? Object.keys(components).filter(
				(key) => !ADMIN_OPS_COMPONENT_KEYS.some((known) => known === key),
			)
		: []
	const componentEntries: ReadonlyArray<readonly [string, AdminOpsComponentStatus]> = components
		? [...ADMIN_OPS_COMPONENT_KEYS, ...extraComponentKeys].flatMap((key) => {
				const info = components[key]
				return info ? [[key, info] as const] : []
			})
		: []

	const labelOfComponent = (key: string): string => {
		if (key in COMPONENT_LABELS) {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- guarded by key in COMPONENT_LABELS
			return i18n._(COMPONENT_LABELS[key as AdminOpsComponentKey])
		}
		return key
	}

	const componentStatusLabel = (info: AdminOpsComponentStatus): string => {
		if (info.status === 'fallback') return t`降级`
		if (info.available) return t`可用`
		return t`不可用`
	}

	return (
		<div className="flex flex-col gap-8">
			{safeMode && (
				<Notice tone="warning" icon={ShieldAlert}>
					<p className="font-bold">
						<Trans>安全模式已启用</Trans>
					</p>
					<p className="text-meta">
						<Trans>系统当前运行在安全模式下，部分非核心插件或自动任务已被暂停。</Trans>
					</p>
				</Notice>
			)}

			{restartSuggested && (
				<Notice tone="warning" icon={RotateCw}>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div>
							<p className="font-bold">
								<Trans>建议重启服务</Trans>
							</p>
							<p className="text-meta">
								<Trans>检测到需要重启才能完全生效的运行时变更，请在方便时重启单进程服务。</Trans>
							</p>
						</div>
						<StageLink to="/admin/ops" className="text-ink-strong text-meta font-bold underline">
							<Trans>前往运维页</Trans>
						</StageLink>
					</div>
				</Notice>
			)}

			<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
				<StageLink
					to="/admin/ops"
					className="border-line-soft bg-panel hover:bg-hover flex items-center gap-2 rounded-[2px] border px-3 py-2 text-ui"
				>
					<Wrench aria-hidden size={15} className="text-ink-weak shrink-0" />
					<span className="text-ink-strong font-bold">
						<Trans>运维</Trans>
					</span>
					<span className="text-ink-faint ml-auto text-micro">
						<Trans>组件与任务</Trans>
					</span>
				</StageLink>
				<StageLink
					to="/admin/plugins"
					className="border-line-soft bg-panel hover:bg-hover flex items-center gap-2 rounded-[2px] border px-3 py-2 text-ui"
				>
					<Puzzle aria-hidden size={15} className="text-ink-weak shrink-0" />
					<span className="text-ink-strong font-bold">
						<Trans>插件</Trans>
					</span>
					<span className="text-ink-faint ml-auto text-micro">
						<Trans>启停与配置</Trans>
					</span>
				</StageLink>
				<StageLink
					to="/admin/audit"
					className="border-line-soft bg-panel hover:bg-hover flex items-center gap-2 rounded-[2px] border px-3 py-2 text-ui"
				>
					<FileClock aria-hidden size={15} className="text-ink-weak shrink-0" />
					<span className="text-ink-strong font-bold">
						<Trans>审计</Trans>
					</span>
					<span className="text-ink-faint ml-auto text-micro">
						<Trans>筛选与导出</Trans>
					</span>
				</StageLink>
			</div>

			{!overviewAvailable && (
				<Notice tone="info">
					{overviewError !== undefined
						? t`概览接口暂时返回错误：${overviewError}。以下仍展示实时插件状态。`
						: t`概览监控接口（/api/forum/admin/overview）尚未接入，以下展示来自 /api/forum/admin/plugins 的实时插件状态。`}
				</Notice>
			)}

			<section>
				<SectionLabel>
					<Trans>系统健康</Trans>
				</SectionLabel>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<Panel className="border-line-soft flex flex-col gap-1 border p-4">
						<span className="text-ink-faint text-meta">
							<Trans>服务状态</Trans>
						</span>
						<div className="mt-1 flex items-center gap-2">
							<Tag tone={healthTone(health)}>
								{health === 'ok' ? t`正常` : health === 'degraded' ? t`降级` : t`未知`}
							</Tag>
						</div>
					</Panel>
					<Panel className="border-line-soft flex flex-col gap-1 border p-4">
						<span className="text-ink-faint text-meta">
							<Trans>版本</Trans>
						</span>
						<span className="text-ink-strong font-mono text-heading font-bold">
							{overview?.version ?? '—'}
						</span>
					</Panel>
					<Panel className="border-line-soft flex flex-col gap-1 border p-4">
						<span className="text-ink-faint text-meta">
							<Trans>运行时 Epoch</Trans>
						</span>
						<span className="text-ink-strong font-mono text-heading font-bold tabular-nums">
							{epoch ?? '—'}
						</span>
					</Panel>
					<Panel className="border-line-soft flex flex-col gap-1 border p-4">
						<span className="text-ink-faint text-meta">
							<Trans>运行时长</Trans>
						</span>
						<span className="text-ink-strong font-mono text-heading font-bold tabular-nums">
							{formatUptime(overview?.uptimeSeconds)}
						</span>
					</Panel>
				</div>
				{componentEntries.length > 0 && (
					<div className="mt-3 flex flex-wrap gap-2">
						{componentEntries.map(([key, info]) => {
							const label = labelOfComponent(key)
							const statusLabel = componentStatusLabel(info)
							return (
								<Tag key={key} tone={componentTone(info)}>
									{t`${label}：${statusLabel}`}
								</Tag>
							)
						})}
					</div>
				)}
			</section>

			<section>
				<SectionLabel
					actions={
						<StageLink
							to="/admin/plugins"
							className="text-ink-weak hover:text-ink-strong text-meta"
						>
							<Trans>查看全部插件</Trans>
						</StageLink>
					}
				>
					<Trans>插件状态</Trans>
				</SectionLabel>
				{!pluginsAvailable ? (
					<Notice tone="info">
						{pluginsError !== undefined
							? t`插件状态接口暂时返回错误：${pluginsError}。`
							: t`未能读取 /api/forum/admin/plugins 状态。`}
					</Notice>
				) : (
					<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
						<StatCard to="/admin/plugins" label={t`总数`} value={counts.total} tone="neutral" />
						<StatCard
							to="/admin/plugins?status=running"
							label={t`运行中`}
							value={counts.running}
							tone="success"
						/>
						<StatCard
							to="/admin/plugins?status=failed"
							label={t`失败`}
							value={counts.failed}
							tone={counts.failed > 0 ? 'danger' : 'neutral'}
						/>
						<StatCard
							to="/admin/plugins?status=missing-deps"
							label={t`缺依赖`}
							value={counts.missingDeps}
							tone={counts.missingDeps > 0 ? 'warning' : 'neutral'}
						/>
						<StatCard
							to="/admin/plugins?status=stopped"
							label={t`已停止`}
							value={counts.stopped}
							tone="neutral"
						/>
					</div>
				)}
			</section>

			<section>
				<SectionLabel>
					<Trans>事件循环延迟</Trans>
				</SectionLabel>
				<Panel className="border-line-soft border p-4">
					{eventLoop && eventLoop.enabled !== false ? (
						<div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
							<MetricCell label="p50" value={formatMs(eventLoop.p50Ms)} />
							<MetricCell label="p95" value={formatMs(eventLoop.p95Ms)} />
							<MetricCell label="p99" value={formatMs(eventLoop.p99Ms)} />
							<MetricCell label={t`均值`} value={formatMs(eventLoop.meanMs)} />
						</div>
					) : (
						<p className="text-ink-weak text-meta">
							<Trans>暂无事件循环延迟采样数据。</Trans>
						</p>
					)}
				</Panel>
			</section>

			<section>
				<SectionLabel>
					<Trans>慢插件</Trans>
				</SectionLabel>
				{slowPlugins.length === 0 ? (
					<EmptyState icon={Activity} title={t`暂无慢插件记录`} />
				) : (
					<Panel className="border-line-soft overflow-x-auto border">
						<table className="w-full text-left text-ui">
							<thead className="border-line-soft text-ink-faint border-b text-meta">
								<tr>
									<th className="px-3 py-2 font-normal">
										<Trans>插件</Trans>
									</th>
									<th className="px-3 py-2 font-normal">
										<Trans>最慢操作</Trans>
									</th>
									<th className="px-3 py-2 text-right font-normal">
										<Trans>最大 / 平均耗时</Trans>
									</th>
									<th className="px-3 py-2 text-right font-normal">
										<Trans>次数 / 错误</Trans>
									</th>
									<th className="px-3 py-2 text-right font-normal">
										<Trans>最近错误</Trans>
									</th>
								</tr>
							</thead>
							<tbody className="divide-line-soft divide-y">
								{slowPlugins.map((metric) => {
									const op = metric.slowestOperation
									const opLabel = op ? `${op.kind}:${op.name}` : '—'
									return (
										<tr key={metric.pluginId}>
											<td className="text-ink-strong px-3 py-2 font-mono">{metric.pluginId}</td>
											<td className="text-ink-weak px-3 py-2 font-mono text-meta">{opLabel}</td>
											<td className="px-3 py-2 text-right tabular-nums">
												{formatMs(metric.maxMs)} / {formatMs(metric.avgMs)}
											</td>
											<td className="px-3 py-2 text-right tabular-nums">
												{metric.count} / {metric.errorCount}
											</td>
											<td className="text-ink-faint px-3 py-2 text-right text-micro">
												{metric.lastErrorAt ? <Timestamp iso={metric.lastErrorAt} /> : '—'}
											</td>
										</tr>
									)
								})}
							</tbody>
						</table>
					</Panel>
				)}
			</section>

			<section>
				<SectionLabel
					actions={
						<StageLink to="/admin/audit" className="text-ink-weak hover:text-ink-strong text-meta">
							<Trans>查看完整审计</Trans>
						</StageLink>
					}
				>
					<Trans>最近审计</Trans>
				</SectionLabel>
				{recentAudit.length === 0 ? (
					<Panel className="border-line-soft border p-4">
						<p className="text-ink-weak text-meta">
							<Trans>暂无最近审计记录。</Trans>
						</p>
					</Panel>
				) : (
					<Panel as="ul" className="border-line-soft divide-line-soft divide-y border">
						{recentAudit.map((entry) => (
							<li
								key={entry.id}
								className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5"
							>
								<Tag tone="neutral">{entry.action}</Tag>
								<span className="text-ink-strong min-w-0 flex-1 truncate">
									{summarizeAuditDetail(entry)}
								</span>
								<span className="text-ink-weak text-meta">{entry.actorId ?? t`系统`}</span>
								<Timestamp iso={entry.createdAt} className="text-ink-faint text-micro" />
							</li>
						))}
					</Panel>
				)}
			</section>
		</div>
	)
}

function StatCard({
	to,
	label,
	value,
	tone,
}: {
	to: string
	label: string
	value: number
	tone: TagTone
}) {
	return (
		<StageLink
			to={to}
			className="border-line-soft bg-panel hover:bg-hover flex flex-col gap-1 rounded-[2px] border p-4"
		>
			<div className="flex items-center justify-between gap-2">
				<span className="text-ink-faint text-meta">{label}</span>
				{tone !== 'neutral' && (
					<span
						aria-hidden
						className={`size-2 shrink-0 rounded-full ${
							tone === 'success'
								? 'bg-success'
								: tone === 'danger'
									? 'bg-danger'
									: tone === 'warning'
										? 'bg-warning'
										: 'bg-accent'
						}`}
					/>
				)}
			</div>
			<span className="text-ink-strong text-[22px] font-bold tabular-nums">{value}</span>
		</StageLink>
	)
}

function MetricCell({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex flex-col gap-0.5">
			<span className="text-ink-faint text-meta">{label}</span>
			<span className="text-ink-strong font-mono text-heading font-bold tabular-nums">{value}</span>
		</div>
	)
}

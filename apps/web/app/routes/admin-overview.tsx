import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { CheckCircle2, RotateCw, ShieldAlert } from 'lucide-react'
import { data } from 'react-router'

import type { Route } from './+types/admin-overview'
import { StageLink } from '../components/stage/stage'
import {
	Notice,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
	useUiTimeZone,
	type TagTone,
} from '@pluxum/ui'
import { resolveAuditActors } from '../lib/admin-actors.server'
import {
	describeAuditAction,
	formatAuditSummary,
	resolvePluginTitle,
	shortenId,
	type AuditActorInfo,
} from '../lib/admin-catalog'
import {
	ADMIN_OPS_COMPONENT_KEYS,
	countPluginsByStatus,
	fetchAdminRuntimeJson,
	formatUptime,
	type AdminOpsComponentKey,
	type AdminOpsComponentStatus,
	type AdminOverviewResponse,
	type AdminPluginsResponse,
	type SlowPluginMetric,
} from '../lib/admin-p4'

const COMPONENT_LABELS: Readonly<Record<AdminOpsComponentKey, MessageDescriptor>> = {
	db: msg`数据库`,
	redis: msg`Redis`,
	cache: msg`缓存`,
	storage: msg`存储`,
	jobs: msg`任务队列`,
	workers: msg`Worker 池`,
}

const EMPTY_ACTORS: Readonly<Record<string, AuditActorInfo>> = {}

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

	const recentAudit = overviewResult.ok ? (overviewResult.value.recentAudit ?? []) : []
	const actors = recentAudit.length > 0 ? await resolveAuditActors(request, recentAudit) : {}

	return {
		pluginsAvailable: pluginsResult.ok,
		pluginsError: !pluginsResult.ok && pluginsResult.available ? pluginsResult.message : undefined,
		plugins: pluginsResult.ok ? pluginsResult.value : null,
		overviewAvailable: overviewResult.ok,
		overviewError:
			!overviewResult.ok && overviewResult.available ? overviewResult.message : undefined,
		overview: overviewResult.ok ? overviewResult.value : null,
		actors,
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

/** Thresholds above which a plugin operation is worth flagging in the overview diagnostics card. */
const SLOW_STARTUP_THRESHOLD_MS = 200
const SLOW_RUNTIME_THRESHOLD_MS = 100

function isStartupSetupOp(metric: SlowPluginMetric): boolean {
	const op = metric.slowestOperation
	return op?.kind === 'hook' && op.name === 'setup'
}

function shouldFlagSlowPlugin(metric: SlowPluginMetric): boolean {
	if (metric.errorCount > 0) return true
	const threshold = isStartupSetupOp(metric) ? SLOW_STARTUP_THRESHOLD_MS : SLOW_RUNTIME_THRESHOLD_MS
	return metric.maxMs >= threshold
}

function subtractBaseline(value: number | undefined, baseline: number): number | undefined {
	if (value === undefined || !Number.isFinite(value)) return undefined
	return Math.max(0, value - baseline)
}

function formatMs(value: number | undefined): string {
	if (value === undefined || !Number.isFinite(value)) return '—'
	return `${value.toFixed(1)} ms`
}

function formatLagMs(value: number | undefined): string {
	if (value === undefined || !Number.isFinite(value)) return '—'
	if (value < 0.1) return '< 0.1 ms'
	return `${value.toFixed(1)} ms`
}

function lagStatusOf(peakMs: number | undefined): {
	tone: TagTone
	label: MessageDescriptor
} {
	if (peakMs === undefined || peakMs < 20) return { tone: 'success', label: msg`流畅` }
	if (peakMs < 100) return { tone: 'warning', label: msg`轻微波动` }
	return { tone: 'danger', label: msg`存在卡顿` }
}

function describePluginOperation(
	i18n: ReturnType<typeof useLingui>['i18n'],
	op: NonNullable<SlowPluginMetric['slowestOperation']>,
): string {
	if (op.kind === 'hook' && op.name === 'setup') return i18n._(msg`启动初始化`)
	if (op.kind === 'hook' && op.name === 'config.update') return i18n._(msg`更新配置`)
	if (op.kind === 'hook' && op.name === 'dispose') return i18n._(msg`停用清理`)
	if (op.kind === 'action' && op.name.startsWith('ops.')) {
		const action = op.name.slice(4)
		return i18n._(msg`运维操作：${action}`)
	}
	return `${op.kind}:${op.name}`
}

export interface AdminOverviewViewProps {
	readonly pluginsAvailable: boolean
	readonly pluginsError?: string
	readonly plugins: AdminPluginsResponse | null
	readonly overviewAvailable: boolean
	readonly overviewError?: string
	readonly overview: AdminOverviewResponse | null
	readonly actors?: Readonly<Record<string, AuditActorInfo>>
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
			actors={loaderData.actors}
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
	actors = EMPTY_ACTORS,
}: AdminOverviewViewProps) {
	const { t, i18n } = useLingui()
	const timeZone = useUiTimeZone()
	const pluginList = plugins?.plugins ?? []
	const counts = countPluginsByStatus(pluginList)
	const attentionCount = counts.failed + counts.missingDeps
	const attentionHref =
		counts.failed > 0 ? '/admin/plugins?status=failed' : '/admin/plugins?status=missing-deps'
	const safeMode = overview?.safeMode === true || plugins?.safeMode === true
	const restartSuggested = overview?.restartSuggested === true || plugins?.restartSuggested === true
	const epoch = overview?.epoch ?? plugins?.epoch
	const health = overview?.health
	const eventLoop = overview?.eventLoop
	const hasEventLoop = eventLoop !== null && eventLoop !== undefined && eventLoop.enabled !== false
	const loopBaselineMs =
		eventLoop?.resolutionMs !== undefined && Number.isFinite(eventLoop.resolutionMs)
			? eventLoop.resolutionMs
			: 0
	const lagP50 = subtractBaseline(eventLoop?.p50Ms, loopBaselineMs)
	const lagMean = subtractBaseline(eventLoop?.meanMs, loopBaselineMs)
	const lagP95 = subtractBaseline(eventLoop?.p95Ms, loopBaselineMs)
	const lagP99 = subtractBaseline(eventLoop?.p99Ms, loopBaselineMs)
	const lagStatus = lagStatusOf(lagP99)
	const slowPlugins = (overview?.slowPlugins ?? []).filter(shouldFlagSlowPlugin)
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
	const healthyComponentCount = componentEntries.filter(
		([, info]) => info.available && info.status !== 'fallback',
	).length
	const degradedComponentCount = componentEntries.filter(
		([, info]) => info.status === 'fallback' || !info.available,
	).length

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

	const systemMetaParts: string[] = []
	if (overview?.version) systemMetaParts.push(`v${overview.version}`)
	if (overview?.uptimeSeconds !== undefined) {
		systemMetaParts.push(t`已运行 ${formatUptime(overview.uptimeSeconds)}`)
	}
	if (epoch !== undefined) systemMetaParts.push(`epoch ${epoch}`)
	const systemMetaLine = systemMetaParts.join(' · ')

	return (
		<div className="flex flex-col gap-6">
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

			{!overviewAvailable && (
				<Notice tone="info">
					{overviewError !== undefined
						? t`概览接口暂时返回错误：${overviewError}。以下仍展示实时插件状态。`
						: t`概览监控接口（/api/forum/admin/overview）尚未接入，以下展示来自 /api/forum/admin/plugins 的实时插件状态。`}
				</Notice>
			)}

			{!pluginsAvailable && (
				<Notice tone="info">
					{pluginsError !== undefined
						? t`插件状态接口暂时返回错误：${pluginsError}。`
						: t`未能读取 /api/forum/admin/plugins 状态。`}
				</Notice>
			)}

			{/* High-signal summary cards */}
			<section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
				<Panel className="border-line-soft flex flex-col justify-between gap-2 border p-4">
					<div className="flex items-center justify-between gap-2">
						<span className="text-ink-faint text-meta">
							<Trans>服务状态</Trans>
						</span>
						<Tag tone={healthTone(health)}>
							{health === 'ok' ? t`正常` : health === 'degraded' ? t`降级` : t`未知`}
						</Tag>
					</div>
					<p className="text-ink-weak truncate font-mono text-micro tabular-nums">
						{systemMetaLine || '—'}
					</p>
				</Panel>

				<StageLink
					to="/admin/plugins?status=running"
					className="border-line-soft bg-panel hover:bg-hover flex flex-col justify-between gap-2 rounded-[2px] border p-4"
				>
					<div className="flex items-center justify-between gap-2">
						<span className="text-ink-faint text-meta">
							<Trans>运行中插件</Trans>
						</span>
						<span aria-hidden className="bg-success size-2 shrink-0 rounded-full" />
					</div>
					<div className="flex items-baseline gap-1.5">
						<span className="text-ink-strong text-[22px] leading-none font-bold tabular-nums">
							{pluginsAvailable ? counts.running : '—'}
						</span>
						{pluginsAvailable && (
							<span className="text-ink-faint text-meta tabular-nums">/ {counts.total}</span>
						)}
					</div>
				</StageLink>

				<StageLink
					to={attentionCount > 0 ? attentionHref : '/admin/plugins'}
					className="border-line-soft bg-panel hover:bg-hover flex flex-col justify-between gap-2 rounded-[2px] border p-4"
				>
					<div className="flex items-center justify-between gap-2">
						<span className="text-ink-faint text-meta">
							<Trans>异常插件</Trans>
						</span>
						{attentionCount > 0 && (
							<span
								aria-hidden
								className={`size-2 shrink-0 rounded-full ${counts.failed > 0 ? 'bg-danger' : 'bg-warning'}`}
							/>
						)}
					</div>
					<div className="flex items-baseline gap-2">
						<span
							className={`text-[22px] leading-none font-bold tabular-nums ${
								counts.failed > 0
									? 'text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]'
									: attentionCount > 0
										? 'text-[color-mix(in_srgb,var(--c-warning)_65%,var(--c-text-strong))]'
										: 'text-ink-strong'
							}`}
						>
							{pluginsAvailable ? attentionCount : '—'}
						</span>
						{pluginsAvailable && (
							<span className="text-ink-faint text-micro tabular-nums">
								{attentionCount > 0
									? t`失败 ${counts.failed} · 缺依赖 ${counts.missingDeps}`
									: counts.stopped > 0
										? t`已停止 ${counts.stopped}`
										: t`全部正常`}
							</span>
						)}
					</div>
				</StageLink>

				<StageLink
					to="/admin/ops"
					className="border-line-soft bg-panel hover:bg-hover flex flex-col justify-between gap-2 rounded-[2px] border p-4"
				>
					<div className="flex items-center justify-between gap-2">
						<span className="text-ink-faint text-meta">
							<Trans>基础设施</Trans>
						</span>
						{componentEntries.length > 0 && (
							<span
								aria-hidden
								className={`size-2 shrink-0 rounded-full ${degradedComponentCount > 0 ? 'bg-warning' : 'bg-success'}`}
							/>
						)}
					</div>
					<div className="flex items-baseline gap-1.5">
						<span className="text-ink-strong text-[22px] leading-none font-bold tabular-nums">
							{componentEntries.length > 0 ? healthyComponentCount : '—'}
						</span>
						{componentEntries.length > 0 && (
							<span className="text-ink-faint text-meta tabular-nums">
								/ {componentEntries.length} {t`正常`}
							</span>
						)}
					</div>
				</StageLink>
			</section>

			{componentEntries.length > 0 && (
				<div className="flex flex-wrap items-center gap-2">
					{componentEntries.map(([key, info]) => {
						const label = labelOfComponent(key)
						const statusLabel = componentStatusLabel(info)
						return (
							<StageLink key={key} to="/admin/ops">
								<Tag tone={componentTone(info)}>{t`${label}：${statusLabel}`}</Tag>
							</StageLink>
						)
					})}
				</div>
			)}

			<div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
				<section className="xl:col-span-7">
					<SectionLabel
						actions={
							<StageLink
								to="/admin/audit"
								className="text-ink-weak hover:text-ink-strong text-meta"
							>
								<Trans>查看完整审计</Trans>
							</StageLink>
						}
					>
						<Trans>最近操作</Trans>
					</SectionLabel>
					{recentAudit.length === 0 ? (
						<Panel className="border-line-soft border p-4">
							<p className="text-ink-weak text-meta">
								<Trans>暂无最近审计记录。</Trans>
							</p>
						</Panel>
					) : (
						<Panel as="ul" className="border-line-soft divide-line-soft divide-y border">
							{recentAudit.map((entry) => {
								const actionMeta = describeAuditAction(i18n, entry.action)
								const actor = entry.actorId ? actors[entry.actorId] : undefined
								const actorLabel = actor
									? actor.displayName
									: entry.actorId
										? shortenId(entry.actorId)
										: t`系统`
								return (
									<li
										key={entry.id}
										className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5"
									>
										<Tag tone={actionMeta.tone} className={!actionMeta.known ? 'font-mono' : ''}>
											{actionMeta.label}
										</Tag>
										<span className="text-ink-strong min-w-0 flex-1 basis-48 text-ui">
											{formatAuditSummary(entry, i18n, timeZone)}
										</span>
										<span className="text-ink-weak shrink-0 text-meta">{actorLabel}</span>
										<Timestamp
											iso={entry.createdAt}
											className="text-ink-faint shrink-0 text-micro"
										/>
									</li>
								)
							})}
						</Panel>
					)}
				</section>

				<section className="flex flex-col gap-4 xl:col-span-5">
					<div>
						<SectionLabel>
							<Trans>运行诊断</Trans>
						</SectionLabel>
						{!hasEventLoop && slowPlugins.length === 0 ? (
							<Panel className="border-line-soft flex items-center gap-2.5 border p-4 text-meta">
								<CheckCircle2 aria-hidden size={16} className="text-success shrink-0" />
								<span className="text-ink-weak">
									<Trans>运行平稳，暂无慢插件或延迟异常。</Trans>
								</span>
							</Panel>
						) : (
							<div className="flex flex-col gap-3">
								{hasEventLoop && (
									<Panel className="border-line-soft border p-4">
										<div className="mb-2.5 flex items-center justify-between gap-2">
											<div>
												<p className="text-ink-strong text-ui font-bold">
													<Trans>服务响应延迟</Trans>
												</p>
												<p className="text-ink-faint mt-0.5 text-micro">
													{loopBaselineMs > 0 ? (
														<Trans>扣除 {loopBaselineMs} ms 采样基准后的额外等待时间</Trans>
													) : (
														<Trans>主线程额外等待时间，越低越流畅</Trans>
													)}
												</p>
											</div>
											<Tag tone={lagStatus.tone}>{i18n._(lagStatus.label)}</Tag>
										</div>
										<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
											<MetricCell label={t`平时`} value={formatLagMs(lagP50)} hint="p50" />
											<MetricCell label={t`平均`} value={formatLagMs(lagMean)} hint="mean" />
											<MetricCell label={t`较慢时`} value={formatLagMs(lagP95)} hint="p95" />
											<MetricCell label={t`偶发峰值`} value={formatLagMs(lagP99)} hint="p99" />
										</div>
									</Panel>
								)}
								{slowPlugins.length === 0 ? (
									<Panel className="border-line-soft flex items-center gap-2.5 border p-4 text-meta">
										<CheckCircle2 aria-hidden size={16} className="text-success shrink-0" />
										<span className="text-ink-weak">
											<Trans>
												暂无异常耗时或报错插件（仅提示报错，或启动 ≥ 200 ms / 运行 ≥ 100 ms）。
											</Trans>
										</span>
									</Panel>
								) : (
									<Panel className="border-line-soft overflow-x-auto border">
										<p className="border-line-soft text-ink-faint border-b px-3 py-2 text-micro">
											<Trans>仅显示报错项，或启动 ≥ 200 ms / 运行 ≥ 100 ms 的插件</Trans>
										</p>
										<table className="w-full text-left text-meta">
											<thead className="border-line-soft text-ink-faint border-b">
												<tr>
													<th className="px-3 py-2 font-normal">
														<Trans>需关注的插件</Trans>
													</th>
													<th className="px-3 py-2 text-right font-normal">
														<Trans>最慢 / 平均</Trans>
													</th>
													<th className="px-3 py-2 text-right font-normal">
														<Trans>次数 / 错误</Trans>
													</th>
												</tr>
											</thead>
											<tbody className="divide-line-soft divide-y">
												{slowPlugins.map((metric) => {
													const op = metric.slowestOperation
													const opText = op ? describePluginOperation(i18n, op) : undefined
													const rawOp = op ? `${op.kind}:${op.name}` : undefined
													const pluginTitle = resolvePluginTitle(i18n, metric.pluginId)
													return (
														<tr key={metric.pluginId}>
															<td className="px-3 py-2">
																<span className="text-ink-strong block font-bold">
																	{pluginTitle}
																</span>
																<span title={rawOp} className="text-ink-faint block text-micro">
																	{opText ?? metric.pluginId}
																	{pluginTitle !== metric.pluginId && (
																		<span className="ml-1.5 font-mono">{metric.pluginId}</span>
																	)}
																</span>
															</td>
															<td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
																{formatMs(metric.maxMs)} / {formatMs(metric.avgMs)}
															</td>
															<td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
																{metric.errorCount > 0 ? (
																	<span className="text-danger font-medium">
																		<Trans>
																			{metric.count} 次 · {metric.errorCount} 错误
																		</Trans>
																	</span>
																) : (
																	<span className="text-ink-weak">
																		<Trans>{metric.count} 次</Trans>
																	</span>
																)}
															</td>
														</tr>
													)
												})}
											</tbody>
										</table>
									</Panel>
								)}
							</div>
						)}
					</div>
				</section>
			</div>
		</div>
	)
}

function MetricCell({ label, value, hint }: { label: string; value: string; hint?: string }) {
	return (
		<div className="flex flex-col gap-0.5" title={hint}>
			<span className="text-ink-faint text-micro">{label}</span>
			<span className="text-ink-strong font-mono text-ui font-bold tabular-nums">{value}</span>
		</div>
	)
}

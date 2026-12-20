import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import {
	ArrowLeft,
	ChevronRight,
	KeyRound,
	Puzzle,
	RotateCw,
	ShieldAlert,
	SlidersHorizontal,
	Trash2,
	X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
	data,
	useRevalidator,
	useSearchParams,
	type ShouldRevalidateFunctionArgs,
} from 'react-router'

import type { Route } from './+types/admin-plugins'
import {
	PluginConfigForm,
	type PluginConfigSubmitMeta,
	type PluginConfigSubmitResult,
} from '../components/admin/plugin-config-form'
import { StageLink } from '../components/stage/stage'
import {
	Button,
	ConfirmDialog,
	EmptyState,
	IconButton,
	NativeSelect,
	Notice,
	Panel,
	Tag,
	type TagTone,
} from '@pluxum/ui'
import { getPluginMeta, PLUGIN_CATEGORY_LABELS } from '../lib/admin-catalog'
import {
	fetchAdminRuntimeJson,
	formatOidcProviderName,
	mutateAdminRuntimeJson,
	type AdminPluginRecord,
	type AdminPluginsResponse,
	type AdminPluginStatus,
	type AdminSudoStatus,
} from '../lib/admin-p4'

const STATUS_META: Readonly<
	Record<AdminPluginStatus, { label: MessageDescriptor; tone: TagTone; dot: string }>
> = {
	running: { label: msg`运行中`, tone: 'success', dot: 'bg-success' },
	failed: { label: msg`失败`, tone: 'danger', dot: 'bg-danger' },
	'missing-deps': { label: msg`缺依赖`, tone: 'warning', dot: 'bg-warning' },
	stopped: { label: msg`已停止`, tone: 'neutral', dot: 'bg-ink-faint' },
	registered: { label: msg`已注册`, tone: 'accent', dot: 'bg-accent' },
}

const UNKNOWN_STATUS_META: { label: MessageDescriptor; tone: TagTone; dot: string } = {
	label: msg`未知`,
	tone: 'neutral',
	dot: 'bg-ink-faint',
}

const PROTECTED_PLUGIN_IDS = new Set(['host-ingress', 'core'])

/** Skip loader refetch when only `?plugin=` changes so selecting plugins stays instant. */
export function shouldRevalidate({
	currentUrl,
	nextUrl,
	formMethod,
	defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs): boolean {
	if (!formMethod || formMethod === 'GET') {
		if (currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search) {
			const prev = new URLSearchParams(currentUrl.search)
			const next = new URLSearchParams(nextUrl.search)
			prev.delete('plugin')
			next.delete('plugin')
			prev.sort()
			next.sort()
			if (prev.toString() === next.toString()) return false
		}
	}
	return defaultShouldRevalidate
}

export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const initialStatus = url.searchParams.get('status') ?? ''
	const initialQuery = url.searchParams.get('q') ?? ''
	const initialPlugin = url.searchParams.get('plugin') ?? ''
	const sudoCallback = url.searchParams.get('sudo')
	const [result, sudoResult] = await Promise.all([
		fetchAdminRuntimeJson<AdminPluginsResponse>(request, '/admin/plugins'),
		fetchAdminRuntimeJson<AdminSudoStatus>(request, '/admin/sudo'),
	])
	if (!result.ok && result.available) {
		throw data(result.message, { status: result.status })
	}
	return {
		available: result.ok,
		epoch: result.ok ? result.value.epoch : 0,
		safeMode: result.ok ? result.value.safeMode === true : false,
		restartSuggested: result.ok ? result.value.restartSuggested === true : false,
		plugins: result.ok ? result.value.plugins : [],
		sudo: sudoResult.ok ? sudoResult.value : { active: false, remainingMs: 0 },
		sudoCallback,
		initialStatus,
		initialQuery,
		initialPlugin,
	}
}

interface PluginFeedback {
	readonly tone: 'success' | 'warning' | 'danger' | 'info'
	readonly message: string
	readonly sudoRequired?: boolean
}

export default function AdminPluginsRoute({ loaderData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const [searchParams, setSearchParams] = useSearchParams()
	const {
		available,
		epoch,
		safeMode,
		restartSuggested,
		plugins,
		sudo,
		sudoCallback,
		initialStatus,
		initialQuery,
	} = loaderData
	const [query, setQuery] = useState(initialQuery)
	const [statusFilter, setStatusFilter] = useState(initialStatus)
	const [configurableOnly, setConfigurableOnly] = useState(false)
	// Derive selection from React Router's searchParams so revalidation and epoch reloads keep `?plugin=`.
	const urlPlugin = searchParams.get('plugin') ?? ''
	const selectedId = urlPlugin !== '' && plugins.some((p) => p.id === urlPlugin) ? urlPlugin : null
	// Keeps the closing plugin mounted briefly while the right panel slides out.
	const [renderedId, setRenderedId] = useState<string | null>(selectedId)
	if (selectedId !== null && renderedId !== selectedId) {
		setRenderedId(selectedId)
	}
	const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const detailRef = useRef<HTMLDivElement>(null)

	const [optimisticEnabled, setOptimisticEnabled] = useState<Record<string, boolean>>({})
	const [togglingId, setTogglingId] = useState<string | null>(null)
	const [deletingSecret, setDeletingSecret] = useState<{ pluginId: string; key: string } | null>(
		null,
	)
	const [disablingPlugin, setDisablingPlugin] = useState<AdminPluginRecord | null>(null)
	const [feedbackByPlugin, setFeedbackByPlugin] = useState<Record<string, PluginFeedback>>({})
	const [sudoOpen, setSudoOpen] = useState(false)
	const [sudoPassword, setSudoPassword] = useState('')
	const [sudoPending, setSudoPending] = useState(false)
	const [sudoOidcPending, setSudoOidcPending] = useState(false)
	const [sudoError, setSudoError] = useState<string | undefined>(undefined)
	const [sudoCallbackDismissed, setSudoCallbackDismissed] = useState(false)
	const sudoCallbackCode = sudoCallbackDismissed ? null : sudoCallback

	const selectPlugin = useCallback(
		(id: string | null) => {
			if (closeTimerRef.current !== null) {
				clearTimeout(closeTimerRef.current)
				closeTimerRef.current = null
			}
			if (id !== null) {
				setRenderedId(id)
			} else {
				closeTimerRef.current = setTimeout(() => {
					setRenderedId(null)
					closeTimerRef.current = null
				}, 300)
			}
			setSearchParams(
				(prev) => {
					const next = new URLSearchParams(prev)
					if (id !== null) next.set('plugin', id)
					else next.delete('plugin')
					return next
				},
				{ replace: true, preventScrollReset: true },
			)
		},
		[setSearchParams],
	)

	useEffect(() => {
		return () => {
			if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current)
		}
	}, [])

	useEffect(() => {
		if (selectedId === null) return undefined
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return
			if (disablingPlugin !== null || deletingSecret !== null) return
			const target = event.target
			if (
				target instanceof HTMLInputElement ||
				target instanceof HTMLTextAreaElement ||
				target instanceof HTMLSelectElement
			) {
				return
			}
			selectPlugin(null)
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [selectedId, disablingPlugin, deletingSecret, selectPlugin])

	useEffect(() => {
		if (sudoCallback !== null && typeof window !== 'undefined') {
			const current = new URL(window.location.href)
			if (current.searchParams.has('sudo')) {
				current.searchParams.delete('sudo')
				window.history.replaceState(
					window.history.state,
					'',
					`${current.pathname}${current.search}${current.hash}`,
				)
			}
		}
	}, [sudoCallback])

	const sudoMethods = sudo.methods
	const canPassword = sudoMethods === undefined ? true : sudoMethods.includes('password')
	const canOidc = sudoMethods !== undefined && sudoMethods.includes('oidc')
	const oidcLabel = formatOidcProviderName(sudo.oidcLabel)

	const sudoCallbackNotice = useMemo((): {
		tone: 'success' | 'warning' | 'danger'
		message: string
	} | null => {
		if (!sudoCallbackCode) return null
		switch (sudoCallbackCode) {
			case 'ok':
				return sudo.active
					? { tone: 'success', message: t`已完成身份验证，密钥操作已临时解锁。` }
					: null
			case 'canceled':
				return { tone: 'warning', message: t`身份验证已取消。` }
			case 'mismatch':
				return { tone: 'danger', message: t`验证失败：登录的身份提供商账号与当前账号不一致。` }
			case 'stale':
				return {
					tone: 'danger',
					message: t`验证失败：身份提供商未返回有效的最新认证时间（auth_time）。`,
				}
			case 'expired':
				return { tone: 'warning', message: t`验证请求已过期或会话已变更，请重试。` }
			case 'forbidden':
				return { tone: 'danger', message: t`验证失败：当前账号没有管理员权限。` }
			case 'unavailable':
				return { tone: 'danger', message: t`身份提供商暂时不可用，请稍后重试。` }
			default:
				return { tone: 'danger', message: t`身份验证失败，请重试。` }
		}
	}, [sudoCallbackCode, sudo.active, t])

	const startOidcSudo = async () => {
		if (sudoOidcPending) return
		setSudoOidcPending(true)
		setSudoError(undefined)
		setSudoCallbackDismissed(true)
		const current = new URL(window.location.href)
		current.searchParams.delete('sudo')
		const returnTo = `${current.pathname}${current.search}`
		const result = await mutateAdminRuntimeJson<{ url: string }>('/admin/sudo/oidc', {
			method: 'POST',
			body: JSON.stringify({ returnTo }),
		})
		if (!result.ok || !result.data.url) {
			setSudoOidcPending(false)
			setSudoError(result.ok ? t`无法发起 OIDC 验证，请重试` : result.message)
			return
		}
		window.location.assign(result.data.url)
	}

	const submitSudo = async (event: React.FormEvent) => {
		event.preventDefault()
		if (sudoPending || sudoPassword.length === 0) return
		setSudoPending(true)
		setSudoError(undefined)
		setSudoCallbackDismissed(true)
		const result = await mutateAdminRuntimeJson<AdminSudoStatus>('/admin/sudo', {
			method: 'POST',
			body: JSON.stringify({ password: sudoPassword }),
		})
		setSudoPending(false)
		if (!result.ok) {
			setSudoError(result.message)
			return
		}
		setSudoPassword('')
		setSudoOpen(false)
		await revalidator.revalidate()
	}

	const filtered = useMemo(() => {
		const trimmed = query.trim().toLowerCase()
		return plugins.filter((plugin) => {
			if (statusFilter !== '' && plugin.status !== statusFilter) return false
			const hasSchema = plugin.configSchema !== undefined && plugin.configSchema !== null
			if (configurableOnly && !hasSchema) return false
			if (trimmed === '') return true
			const meta = getPluginMeta(plugin.id)
			const title = meta ? i18n._(meta.title).toLowerCase() : ''
			const description = meta ? i18n._(meta.description).toLowerCase() : ''
			return (
				plugin.id.toLowerCase().includes(trimmed) ||
				title.includes(trimmed) ||
				description.includes(trimmed) ||
				(plugin.provides?.toLowerCase().includes(trimmed) ?? false) ||
				(plugin.source?.toLowerCase().includes(trimmed) ?? false)
			)
		})
	}, [plugins, query, statusFilter, configurableOnly, i18n])

	const selectedPlugin =
		selectedId !== null ? (plugins.find((p) => p.id === selectedId) ?? null) : null
	const activeDetailPlugin =
		selectedPlugin ??
		(renderedId !== null ? (plugins.find((p) => p.id === renderedId) ?? null) : null)
	const splitOpen = selectedPlugin !== null

	const setPluginFeedback = (pluginId: string, feedback: PluginFeedback | undefined) => {
		setFeedbackByPlugin((prev) => {
			if (feedback === undefined) {
				if (!(pluginId in prev)) return prev
				const next = { ...prev }
				delete next[pluginId]
				return next
			}
			return { ...prev, [pluginId]: feedback }
		})
	}

	const clearOptimistic = (pluginId: string) => {
		setOptimisticEnabled((prev) => {
			if (!(pluginId in prev)) return prev
			const next = { ...prev }
			delete next[pluginId]
			return next
		})
	}

	const togglePlugin = async (plugin: AdminPluginRecord, nextEnabled: boolean) => {
		const action = nextEnabled ? 'enable' : 'disable'
		setTogglingId(plugin.id)
		setPluginFeedback(plugin.id, undefined)
		setOptimisticEnabled((prev) => ({ ...prev, [plugin.id]: nextEnabled }))
		const result = await mutateAdminRuntimeJson<unknown>(
			`/admin/plugins/${encodeURIComponent(plugin.id)}/${action}`,
			{ method: 'POST' },
		)
		if (!result.ok) {
			clearOptimistic(plugin.id)
			setTogglingId(null)
			if (result.sudoRequired) {
				setPluginFeedback(plugin.id, {
					tone: 'warning',
					sudoRequired: true,
					message: t`需要重新验证身份后才能启停此插件：${result.message}`,
				})
				return
			}
			if (result.unavailable) {
				setPluginFeedback(plugin.id, {
					tone: 'info',
					message: t`插件启停接口尚未接入（/api/forum/admin/plugins/${plugin.id}/${action}）。`,
				})
				return
			}
			setPluginFeedback(plugin.id, {
				tone: 'danger',
				message: result.message || t`切换插件状态失败，请稍后再试`,
			})
			return
		}
		await revalidator.revalidate()
		clearOptimistic(plugin.id)
		setTogglingId(null)
		setPluginFeedback(plugin.id, {
			tone: 'success',
			message: nextEnabled ? t`插件已启用` : t`插件已停用`,
		})
	}

	const deletePluginSecret = async (pluginId: string, secretKey: string) => {
		setPluginFeedback(pluginId, undefined)
		const result = await mutateAdminRuntimeJson<unknown>(
			`/admin/plugins/${encodeURIComponent(pluginId)}/secrets/${encodeURIComponent(secretKey)}`,
			{ method: 'DELETE' },
		)
		if (!result.ok) {
			if (result.sudoRequired) {
				const message = t`需要重新验证身份后才能删除密钥：${result.message}`
				setPluginFeedback(pluginId, {
					tone: 'warning',
					sudoRequired: true,
					message,
				})
				throw new Error(message)
			}
			if (result.unavailable) {
				const message = t`密钥删除接口尚未接入（/api/forum/admin/plugins/${pluginId}/secrets/${secretKey}）。`
				setPluginFeedback(pluginId, { tone: 'info', message })
				throw new Error(message)
			}
			const message = result.message || t`删除密钥失败，请稍后再试`
			setPluginFeedback(pluginId, { tone: 'danger', message })
			throw new Error(message)
		}
		await revalidator.revalidate()
		setPluginFeedback(pluginId, {
			tone: 'success',
			message: t`密钥 ${secretKey} 已删除`,
		})
	}

	const savePluginConfig = async (
		plugin: AdminPluginRecord,
		value: Record<string, unknown>,
		meta: PluginConfigSubmitMeta,
	): Promise<PluginConfigSubmitResult> => {
		setPluginFeedback(plugin.id, undefined)
		const result = await mutateAdminRuntimeJson<unknown>(
			`/admin/plugins/${encodeURIComponent(plugin.id)}/config`,
			{
				method: 'PUT',
				body: JSON.stringify({
					value,
					...(meta.revision !== undefined && meta.revision !== null
						? { expectedRevision: meta.revision }
						: {}),
					...(Object.keys(meta.secrets).length > 0 ? { secrets: meta.secrets } : {}),
				}),
			},
		)
		if (!result.ok) {
			if (result.sudoRequired) {
				const message = t`需要重新验证身份后才能保存敏感配置或密钥：${result.message}`
				setPluginFeedback(plugin.id, {
					tone: 'warning',
					sudoRequired: true,
					message,
				})
				return { ok: false, error: message }
			}
			if (result.unavailable) {
				return {
					ok: false,
					error: t`插件配置保存接口尚未接入（/api/forum/admin/plugins/${plugin.id}/config）。`,
				}
			}
			return {
				ok: false,
				error: result.message || t`保存插件配置失败，请稍后再试`,
			}
		}
		await revalidator.revalidate()
		return { ok: true }
	}

	const filteredCount = filtered.length
	const totalCount = plugins.length

	const renderDetailPanel = (plugin: AdminPluginRecord) => {
		const statusInfo = STATUS_META[plugin.status] ?? UNKNOWN_STATUS_META
		const isProtected = PROTECTED_PLUGIN_IDS.has(plugin.id)
		const hasSchema = plugin.configSchema !== undefined && plugin.configSchema !== null
		const missingDeps = plugin.missingDependencies ?? []
		const missingText = missingDeps.join(', ')
		const secretKeys = plugin.secretKeys ?? []
		const effectiveEnabled =
			optimisticEnabled[plugin.id] ??
			(plugin.enabled !== undefined ? plugin.enabled : plugin.status !== 'stopped')
		const feedback = feedbackByPlugin[plugin.id]
		const toggling = togglingId === plugin.id
		const catalog = getPluginMeta(plugin.id)

		return (
			<Panel className="border-line-soft flex flex-col border">
				<div className="border-line-soft flex flex-col gap-3 border-b px-5 py-4">
					<div className="flex items-start gap-3">
						<div className="min-w-0 flex-1">
							<div className="flex flex-wrap items-center gap-2">
								<h2 className="text-ink-strong text-heading font-bold">
									{catalog ? i18n._(catalog.title) : plugin.id}
								</h2>
								<span className="text-ink-faint font-mono text-meta">{plugin.id}</span>
								<Tag tone={statusInfo.tone}>{i18n._(statusInfo.label)}</Tag>
								{isProtected && <Tag tone="accent">{t`核心`}</Tag>}
								{catalog && (
									<Tag tone="neutral">{i18n._(PLUGIN_CATEGORY_LABELS[catalog.category])}</Tag>
								)}
								{!effectiveEnabled && <Tag tone="neutral">{t`已禁用`}</Tag>}
								{plugin.safeMode && <Tag tone="warning">{t`安全模式`}</Tag>}
							</div>
							{catalog && (
								<p className="text-ink-weak mt-1.5 text-ui">{i18n._(catalog.description)}</p>
							)}
						</div>
						<div className="flex shrink-0 items-center gap-1.5">
							<Button
								type="button"
								size="sm"
								tone={effectiveEnabled ? 'secondary' : 'primary'}
								isPending={toggling}
								isDisabled={(effectiveEnabled && isProtected) || (togglingId !== null && !toggling)}
								onPress={() => {
									if (effectiveEnabled) {
										setDisablingPlugin(plugin)
										return
									}
									void togglePlugin(plugin, true)
								}}
							>
								{effectiveEnabled ? <Trans>停用</Trans> : <Trans>启用</Trans>}
							</Button>
							<IconButton size="sm" label={t`关闭详情（Esc）`} onPress={() => selectPlugin(null)}>
								<X aria-hidden />
							</IconButton>
						</div>
					</div>

					<dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-meta sm:grid-cols-4">
						<div>
							<dt className="text-ink-faint text-micro">
								<Trans>提供服务</Trans>
							</dt>
							<dd className="text-ink-strong truncate font-mono">{plugin.provides ?? '—'}</dd>
						</div>
						<div>
							<dt className="text-ink-faint text-micro">
								<Trans>来源</Trans>
							</dt>
							<dd className="text-ink-strong">
								{plugin.source === 'builtin'
									? t`内置`
									: plugin.source === 'external'
										? t`外部`
										: (plugin.source ?? '—')}
							</dd>
						</div>
						<div>
							<dt className="text-ink-faint text-micro">
								<Trans>插件版本</Trans>
							</dt>
							<dd className="text-ink-strong font-mono">
								{plugin.version ? `v${plugin.version}` : '—'}
							</dd>
						</div>
						<div>
							<dt className="text-ink-faint text-micro">
								<Trans>配置版本</Trans>
							</dt>
							<dd className="text-ink-strong font-mono">
								{plugin.configRevision !== undefined && plugin.configRevision !== null
									? `r${plugin.configRevision}`
									: '—'}
							</dd>
						</div>
					</dl>
				</div>

				<div className="flex flex-col gap-4 px-5 py-4">
					{feedback && (
						<Notice tone={feedback.tone} icon={feedback.sudoRequired ? ShieldAlert : undefined}>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="text-meta">{feedback.message}</span>
								{feedback.sudoRequired && !sudo.active && (canOidc || canPassword) && (
									<Button
										type="button"
										size="sm"
										tone="secondary"
										isPending={canOidc && !canPassword ? sudoOidcPending : undefined}
										onPress={() => {
											if (canOidc && !canPassword) {
												void startOidcSudo()
												return
											}
											setSudoError(undefined)
											setSudoOpen(true)
										}}
									>
										<Trans>验证身份</Trans>
									</Button>
								)}
							</div>
						</Notice>
					)}

					{plugin.error && (
						<Notice tone="danger">
							<span className="font-mono text-meta">{plugin.error}</span>
						</Notice>
					)}

					{missingDeps.length > 0 && (
						<Notice tone="warning">
							<span className="text-meta">{t`缺少依赖：${missingText}`}</span>
						</Notice>
					)}

					{hasSchema && plugin.configSchema ? (
						<PluginConfigForm
							key={plugin.id}
							pluginId={plugin.id}
							schema={plugin.configSchema}
							initialValue={plugin.configValue ?? undefined}
							configuredSecrets={plugin.secretKeys ?? []}
							revision={plugin.configRevision}
							onSubmit={(value, meta) => savePluginConfig(plugin, value, meta)}
						/>
					) : (
						<Notice tone="info">
							<Trans>此插件暂未声明可编辑的配置 Schema（只读状态）。</Trans>
						</Notice>
					)}

					{secretKeys.length > 0 && (
						<div className="border-line-soft flex flex-col gap-2 border-t pt-4">
							<div className="flex items-center gap-2">
								<KeyRound aria-hidden size={14} className="text-ink-weak" />
								<span className="text-ink-strong text-meta font-bold">
									<Trans>已配置密钥（只写）</Trans>
								</span>
							</div>
							<ul className="divide-line-soft border-line-soft divide-y rounded-[2px] border">
								{secretKeys.map((key) => (
									<li
										key={key}
										className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
									>
										<div className="flex items-center gap-2">
											<span className="text-ink-strong font-mono text-meta">{key}</span>
											<Tag tone="success">
												<Trans>已设置</Trans>
											</Tag>
										</div>
										<Button
											type="button"
											size="sm"
											tone="ghost"
											onPress={() => setDeletingSecret({ pluginId: plugin.id, key })}
										>
											<Trash2 aria-hidden size={13} />
											<Trans>删除密钥</Trans>
										</Button>
									</li>
								))}
							</ul>
						</div>
					)}
				</div>
			</Panel>
		)
	}

	return (
		<div className="flex flex-col gap-4">
			{safeMode && (
				<Notice tone="warning" icon={ShieldAlert}>
					<Trans>当前处于安全模式，插件热变更与部分扩展能力可能受限。</Trans>
				</Notice>
			)}

			{restartSuggested && (
				<Notice tone="warning" icon={RotateCw}>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span>
							<Trans>检测到需要重启才能完全生效的插件变更，建议在方便时重启服务。</Trans>
						</span>
						<StageLink to="/admin/ops" className="text-ink-strong text-meta font-bold underline">
							<Trans>前往运维页</Trans>
						</StageLink>
					</div>
				</Notice>
			)}

			{!available ? (
				<EmptyState
					icon={Puzzle}
					title={t`插件管理接口尚未接入`}
					hint={t`后端尚未提供 /api/forum/admin/plugins 响应。`}
				/>
			) : (
				<>
					<Panel className="border-line-soft flex flex-col gap-2.5 border px-3.5 py-2.5">
						<div className="flex flex-wrap items-center gap-2">
							<KeyRound aria-hidden size={14} className="text-ink-weak shrink-0" />
							<Tag tone={sudo.active ? 'success' : 'neutral'}>
								{sudo.active ? t`已解锁` : t`未解锁`}
							</Tag>
							{sudo.active && sudo.remainingMs > 0 && (
								<span className="text-ink-faint text-meta tabular-nums">
									{Math.max(1, Math.ceil(sudo.remainingMs / 60_000))} min
								</span>
							)}
							<span className="text-ink-weak text-meta">
								{sudo.active ? (
									sudo.method === 'oidc' ? (
										<Trans>已通过 {oidcLabel} 重新验证，修改或删除密钥已临时解锁。</Trans>
									) : (
										<Trans>身份已验证，修改或删除密钥已临时解锁。</Trans>
									)
								) : canOidc && !canPassword ? (
									<Trans>修改或删除密钥前需通过 {oidcLabel} 重新验证身份。</Trans>
								) : canPassword && canOidc ? (
									<Trans>修改或删除密钥前需重新验证身份。</Trans>
								) : canPassword ? (
									<Trans>修改或删除密钥前需重新验证密码。</Trans>
								) : (
									<Trans>当前账号未绑定本地密码，且暂无可用的外部重新验证方式。</Trans>
								)}
							</span>
							{!sudo.active && canOidc && !canPassword && (
								<Button
									type="button"
									size="sm"
									tone="secondary"
									className="ml-auto"
									isPending={sudoOidcPending}
									onPress={() => void startOidcSudo()}
								>
									<Trans>通过 {oidcLabel} 验证</Trans>
								</Button>
							)}
							{!sudo.active && canPassword && (
								<Button
									type="button"
									size="sm"
									tone="secondary"
									className="ml-auto"
									onPress={() => {
										setSudoError(undefined)
										setSudoOpen((open) => !open)
									}}
								>
									<Trans>验证身份</Trans>
								</Button>
							)}
						</div>
						{sudoCallbackNotice && (
							<Notice tone={sudoCallbackNotice.tone}>
								<span className="text-meta">{sudoCallbackNotice.message}</span>
							</Notice>
						)}
						{sudoOpen && !sudo.active && canPassword && (
							<form
								onSubmit={(event) => void submitSudo(event)}
								className="flex flex-wrap items-center gap-2"
							>
								<input
									type="password"
									value={sudoPassword}
									autoComplete="current-password"
									onChange={(event) => setSudoPassword(event.currentTarget.value)}
									aria-label={t`当前账号密码`}
									placeholder={t`当前账号密码`}
									className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 basis-52 border outline-none"
								/>
								<Button
									type="submit"
									size="sm"
									tone="primary"
									isPending={sudoPending}
									isDisabled={sudoPassword.length === 0}
								>
									<Trans>确认验证</Trans>
								</Button>
								{canOidc && (
									<Button
										type="button"
										size="sm"
										tone="secondary"
										isPending={sudoOidcPending}
										onPress={() => void startOidcSudo()}
									>
										<Trans>通过 {oidcLabel} 验证</Trans>
									</Button>
								)}
							</form>
						)}
						{sudoError && <span className="text-danger w-full text-meta">{sudoError}</span>}
					</Panel>

					<div className="flex flex-wrap items-center gap-2">
						<input
							type="search"
							value={query}
							onChange={(event) => setQuery(event.currentTarget.value)}
							aria-label={t`搜索插件`}
							placeholder={t`搜索插件名称、ID、简介或服务`}
							className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 basis-56 border outline-none"
						/>
						<NativeSelect
							value={statusFilter}
							aria-label={t`按状态筛选`}
							className="w-32"
							onChange={(event) => setStatusFilter(event.currentTarget.value)}
						>
							<option value="">{t`全部状态`}</option>
							<option value="running">{t`运行中`}</option>
							<option value="failed">{t`失败`}</option>
							<option value="missing-deps">{t`缺依赖`}</option>
							<option value="stopped">{t`已停止`}</option>
							<option value="registered">{t`已注册`}</option>
						</NativeSelect>
						<button
							type="button"
							aria-pressed={configurableOnly}
							onClick={() => setConfigurableOnly((prev) => !prev)}
							className={`flex h-control cursor-pointer items-center gap-1.5 rounded-[2px] border px-3 text-meta whitespace-nowrap ${
								configurableOnly
									? 'border-accent bg-selected text-ink-strong font-bold'
									: 'border-line bg-page text-ink-weak hover:border-ink-weak hover:text-ink-strong'
							}`}
						>
							<SlidersHorizontal aria-hidden size={14} />
							<Trans>仅可配置</Trans>
						</button>
						<span className="text-ink-faint ml-auto text-meta tabular-nums">
							{t`${filteredCount} / ${totalCount} 个插件 · epoch ${epoch}`}
						</span>
					</div>

					{filtered.length === 0 ? (
						<EmptyState icon={Puzzle} title={t`没有匹配的插件`} />
					) : (
						<div className="relative flex flex-col lg:flex-row lg:items-start">
							{/* Animated left pane: full-width grid when idle, smoothly narrows into a sidebar list when a plugin is selected. */}
							<div
								className={`@container/plugins min-w-0 transition-[width] duration-300 ease-[var(--stage-ease)] motion-reduce:transition-none ${
									splitOpen
										? 'max-lg:hidden lg:w-[340px] lg:shrink-0 xl:w-[380px] 2xl:w-[410px]'
										: 'w-full'
								}`}
							>
								<ul
									className={
										splitOpen
											? 'flex flex-col gap-1.5'
											: 'grid grid-cols-1 gap-2.5 @[620px]/plugins:grid-cols-2 @[980px]/plugins:grid-cols-3'
									}
								>
									{filtered.map((plugin) => {
										const statusInfo = STATUS_META[plugin.status] ?? UNKNOWN_STATUS_META
										const isProtected = PROTECTED_PLUGIN_IDS.has(plugin.id)
										const isSelected = selectedId === plugin.id
										const hasSchema =
											plugin.configSchema !== undefined && plugin.configSchema !== null
										const hasIssue =
											Boolean(plugin.error) || (plugin.missingDependencies?.length ?? 0) > 0
										const effectiveEnabled =
											optimisticEnabled[plugin.id] ??
											(plugin.enabled !== undefined ? plugin.enabled : plugin.status !== 'stopped')
										const catalog = getPluginMeta(plugin.id)
										const title = catalog ? i18n._(catalog.title) : plugin.id
										const description = catalog ? i18n._(catalog.description) : undefined

										if (splitOpen) {
											return (
												<li key={plugin.id}>
													<button
														type="button"
														aria-current={isSelected ? 'true' : undefined}
														onClick={() => selectPlugin(isSelected ? null : plugin.id)}
														className={`group flex w-full cursor-pointer items-center gap-2.5 rounded-[2px] border px-3 py-2.5 text-left ${
															isSelected
																? 'border-accent bg-selected/60 shadow-[inset_2px_0_0_var(--c-accent)]'
																: 'border-line-soft bg-panel hover:border-line hover:bg-hover'
														}`}
													>
														<span
															aria-hidden
															title={i18n._(statusInfo.label)}
															className={`size-2 shrink-0 rounded-full ${hasIssue ? 'bg-danger' : statusInfo.dot}`}
														/>
														<div className="min-w-0 flex-1">
															<div className="flex items-center gap-1.5">
																<span className="text-ink-strong truncate font-bold">{title}</span>
																<span className="text-ink-faint truncate font-mono text-micro">
																	{plugin.id}
																</span>
															</div>
															{description && (
																<p className="text-ink-weak mt-0.5 truncate text-micro">
																	{description}
																</p>
															)}
														</div>
														<div className="flex shrink-0 items-center gap-1">
															{hasSchema && (
																<SlidersHorizontal
																	aria-hidden
																	size={13}
																	className="text-ink-faint"
																/>
															)}
															<ChevronRight
																aria-hidden
																size={14}
																className={
																	isSelected
																		? 'text-accent'
																		: 'text-ink-faint group-hover:text-ink-weak'
																}
															/>
														</div>
													</button>
												</li>
											)
										}

										return (
											<li key={plugin.id} className="flex">
												<button
													type="button"
													onClick={() => selectPlugin(plugin.id)}
													className="border-line-soft bg-panel hover:border-line hover:bg-hover group flex w-full cursor-pointer flex-col gap-2.5 rounded-[2px] border p-4 text-left"
												>
													<div className="flex w-full items-start justify-between gap-2">
														<div className="min-w-0 flex-1">
															<div className="flex flex-wrap items-center gap-1.5">
																<span className="text-ink-strong truncate text-title font-bold">
																	{title}
																</span>
																{isProtected && <Tag tone="accent">{t`核心`}</Tag>}
															</div>
															<span className="text-ink-faint font-mono text-micro">
																{plugin.id}
															</span>
														</div>
														<Tag tone={hasIssue ? 'danger' : statusInfo.tone}>
															{i18n._(statusInfo.label)}
														</Tag>
													</div>

													<p className="text-ink-weak line-clamp-2 flex-1 text-meta">
														{description ??
															(plugin.provides
																? t`提供服务：${plugin.provides}`
																: t`内置运行时插件`)}
													</p>

													<div className="border-line-soft mt-auto flex w-full items-center justify-between gap-2 border-t pt-2.5 text-micro">
														<div className="text-ink-faint flex min-w-0 items-center gap-2">
															{catalog && (
																<span>{i18n._(PLUGIN_CATEGORY_LABELS[catalog.category])}</span>
															)}
															{!effectiveEnabled && (
																<span className="text-ink-weak">{t`已禁用`}</span>
															)}
															{plugin.error && (
																<span className="text-danger truncate">{t`有错误`}</span>
															)}
														</div>
														<span className="text-ink-weak group-hover:text-accent flex shrink-0 items-center gap-1 font-bold">
															{hasSchema ? (
																<>
																	<SlidersHorizontal aria-hidden size={12} />
																	<Trans>配置</Trans>
																</>
															) : (
																<>
																	<Trans>详情</Trans>
																	<ChevronRight aria-hidden size={12} />
																</>
															)}
														</span>
													</div>
												</button>
											</li>
										)
									})}
								</ul>
							</div>

							{/* Animated right pane: slides & fades in/out while keeping its box during exit. */}
							<div
								ref={detailRef}
								aria-hidden={!splitOpen}
								inert={!splitOpen}
								className={`min-w-0 transition-[opacity,translate,margin] duration-300 ease-[var(--stage-ease)] motion-reduce:transition-none ${
									splitOpen
										? 'flex-1 translate-x-0 opacity-100 lg:sticky lg:top-[calc(var(--h-pane-bar)+12px)] lg:ml-5 lg:max-h-[calc(100vh-var(--h-pane-bar)-32px)] lg:overflow-y-auto'
										: activeDetailPlugin !== undefined
											? 'pointer-events-none flex-1 translate-x-4 opacity-0 lg:ml-5 max-lg:h-0 max-lg:overflow-hidden'
											: 'pointer-events-none h-0 w-0 flex-none translate-x-4 overflow-hidden opacity-0 lg:ml-0'
								}`}
							>
								{activeDetailPlugin && (
									<div className="flex flex-col gap-3">
										<div className="lg:hidden">
											<Button
												type="button"
												size="sm"
												tone="ghost"
												onPress={() => selectPlugin(null)}
											>
												<ArrowLeft aria-hidden size={14} />
												<Trans>返回插件列表</Trans>
											</Button>
										</div>
										{renderDetailPanel(activeDetailPlugin)}
									</div>
								)}
							</div>
						</div>
					)}
				</>
			)}

			<ConfirmDialog
				isOpen={disablingPlugin !== null}
				onOpenChange={(open) => {
					if (!open) setDisablingPlugin(null)
				}}
				title={disablingPlugin ? t`停用插件 ${disablingPlugin.id}？` : t`停用插件？`}
				confirmLabel={t`停用`}
				onConfirm={async () => {
					if (disablingPlugin === null) return
					await togglePlugin(disablingPlugin, false)
				}}
			/>

			<ConfirmDialog
				isOpen={deletingSecret !== null}
				onOpenChange={(open) => {
					if (!open) setDeletingSecret(null)
				}}
				title={
					deletingSecret
						? t`删除密钥 ${deletingSecret.pluginId}.${deletingSecret.key}？`
						: t`删除密钥？`
				}
				confirmLabel={t`删除密钥`}
				onConfirm={async () => {
					if (deletingSecret === null) return
					await deletePluginSecret(deletingSecret.pluginId, deletingSecret.key)
				}}
			/>
		</div>
	)
}

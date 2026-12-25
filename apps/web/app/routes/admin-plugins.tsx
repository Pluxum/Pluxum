import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import {
	ArrowLeft,
	KeyRound,
	Puzzle,
	RotateCw,
	ShieldAlert,
	SlidersHorizontal,
	Trash2,
	X,
} from 'lucide-react'
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type RefObject,
} from 'react'
import {
	data,
	useLocation,
	useNavigate,
	useRevalidator,
	useRouteLoaderData,
	useSearchParams,
	type ShouldRevalidateFunctionArgs,
} from 'react-router'

import type { Route } from './+types/admin-plugins'
import { InstalledVersions } from '../components/admin/installed-versions'
import { PageConflicts } from '../components/admin/page-conflicts'
import { Advisories, SafetyListPanel } from '../components/admin/plugin-safety'
import {
	PluginConfigForm,
	savePluginConfigDraft,
	type PluginConfigSubmitMeta,
	type PluginConfigSubmitResult,
} from '../components/admin/plugin-config-form'
import { ReplacementChoices } from '../components/admin/replacement-choices'
import { AdminSudoButton, AdminSudoPanel, useAdminSudo } from '../components/admin/sudo-panel'
import { LeaveGuard } from '../components/leave-guard'
import { jumpPaneTo, useSmoothScroll } from '../components/stage/smooth-scroll'
import { NestedPanes, StageLink } from '../components/stage/stage'
import {
	Button,
	ButtonLink,
	ConfirmDialog,
	EmptyState,
	IconButton,
	NativeSelect,
	Notice,
	PaneBar,
	Panel,
	Tag,
	type TagTone,
} from '@pluxum/ui'
import { getPluginMeta, PLUGIN_CATEGORY_LABELS } from '../lib/admin-catalog'
import {
	describeAdminRuntimeError,
	fetchAdminRuntimeJson,
	mutateAdminRuntimeJson,
	type AdminPluginRecord,
	type AdminPluginsResponse,
	type AdminPluginStatus,
	type AdminSudoStatus,
} from '../lib/admin-p4'
import { NARROW_QUERY } from '../lib/media'
import { marketEdition } from '../lib/market.server'
import { installedPageConflicts } from '../lib/page-conflicts.server'
import { localizedTitle } from '../lib/plugin-install'
import { NO_PLUGIN_SAFETY, type PluginSafety } from '../lib/plugin-safety'
import { keepNoticeAcrossReload, takeReloadNotice } from '../lib/reload-notice'
import { onlyPanelChanged } from '../lib/revalidate'
import { defineStage } from '../lib/stage'
import type { loader as rootLoader } from '../root'
import { pluxumServerContext } from '../server-context'

const STATUS_META: Readonly<
	Record<AdminPluginStatus, { label: MessageDescriptor; tone: TagTone; dot: string }>
> = {
	running: { label: msg`运行中`, tone: 'success', dot: 'bg-success' },
	failed: { label: msg`失败`, tone: 'danger', dot: 'bg-danger' },
	'missing-deps': { label: msg`缺依赖`, tone: 'warning', dot: 'bg-warning' },
	stopped: { label: msg`已停止`, tone: 'neutral', dot: 'bg-ink-faint' },
	registered: { label: msg`已注册`, tone: 'accent', dot: 'bg-accent' },
	quarantined: { label: msg`安全停用`, tone: 'danger', dot: 'bg-danger' },
}

const UNKNOWN_STATUS_META: { label: MessageDescriptor; tone: TagTone; dot: string } = {
	label: msg`未知`,
	tone: 'neutral',
	dot: 'bg-ink-faint',
}

/** The plugins are a column of their own beside the admin sections. */
export const handle = defineStage({
	layer: 'page',
	nav: true,
	wide: true,
	aside: true,
	nested: true,
})

/** Forces the next panel-dropping navigation (e.g. after uninstall) to revalidate instead of skipping. */
let forceNextRevalidate = false

/** Selecting a plugin shows data the page already has, so it stays instant. */
export function shouldRevalidate(args: ShouldRevalidateFunctionArgs): boolean {
	if (forceNextRevalidate) {
		forceNextRevalidate = false
		return true
	}
	return onlyPanelChanged(args) ? false : args.defaultShouldRevalidate
}

/** Marks a history entry whose predecessor is this page with no plugin open. */
const OPENED_FROM_LIST = { pluginOpenedFromList: true } as const

function openedFromList(state: unknown): boolean {
	return typeof state === 'object' && state !== null && 'pluginOpenedFromList' in state
}

/**
 * Where the panes stand when another plugin is opened: the detail from its top, and its row in view
 * in the list. A phone shows one of them at a time, so closing the detail returns to the list where
 * it was left.
 */
function usePluginPanes(
	main: RefObject<HTMLElement | null>,
	list: RefObject<HTMLElement | null>,
	selectedId: string | null,
) {
	const listTop = useRef(0)
	const previous = useRef<string | null | undefined>(undefined)
	useLayoutEffect(() => {
		const from = previous.current
		previous.current = selectedId
		if (from === selectedId || main.current === null) return
		if (window.matchMedia(NARROW_QUERY).matches) {
			if (from === undefined) return
			if (selectedId === null) {
				window.scrollTo({ top: listTop.current, behavior: 'instant' })
				return
			}
			const header = document.querySelector<HTMLElement>('header')?.offsetHeight ?? 0
			const top = window.scrollY + main.current.getBoundingClientRect().top - header - 12
			window.scrollTo({ top, behavior: 'instant' })
			return
		}
		if (from !== undefined) jumpPaneTo(main.current, 0)
		if (selectedId === null) return
		list.current
			?.querySelector(`[data-plugin-row="${CSS.escape(selectedId)}"]`)
			?.scrollIntoView({ block: 'nearest' })
	}, [main, list, selectedId])
	return useCallback(() => {
		listTop.current = window.scrollY
	}, [])
}

export async function loader({ request, context }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const initialPlugin = url.searchParams.get('plugin') ?? ''
	const sudoCallback = url.searchParams.get('sudo')
	const [result, sudoResult, safetyResult] = await Promise.all([
		fetchAdminRuntimeJson<AdminPluginsResponse>(request, '/admin/plugins'),
		fetchAdminRuntimeJson<AdminSudoStatus>(request, '/admin/sudo'),
		fetchAdminRuntimeJson<PluginSafety>(request, '/admin/plugin-safety'),
	])
	if (!result.ok) {
		throw data(result.available ? result.message : `HTTP ${result.status}`, {
			status: result.status,
		})
	}
	return {
		epoch: result.value.epoch,
		safeMode: result.value.safeMode === true,
		restartSuggested: result.value.restartSuggested === true,
		plugins: result.value.plugins,
		pageConflicts: await installedPageConflicts(context.get(pluxumServerContext)),
		installAvailable: result.value.installAvailable === true,
		// This site has a market to install from.
		...(marketEdition() === 'client' && { hasMarket: true }),
		safetyList: (safetyResult.ok ? safetyResult.value : NO_PLUGIN_SAFETY).list,
		sudo: sudoResult.ok ? sudoResult.value : { active: false, remainingMs: 0 },
		sudoCallback,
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
	const location = useLocation()
	const navigate = useNavigate()
	const [searchParams, setSearchParams] = useSearchParams()
	const {
		epoch,
		safeMode,
		restartSuggested,
		plugins,
		pageConflicts,
		installAvailable,
		hasMarket = false,
		safetyList,
		sudo,
		sudoCallback,
	} = loaderData
	const forum = useRouteLoaderData<typeof rootLoader>('root')?.meta
	const core = plugins.find((plugin) => plugin.id === 'core')
	const draftGetterRef = useRef<(() => Record<string, unknown>) | null>(null)
	// The filters live in the URL, so links from the overview and refreshes keep them.
	const statusFilter = searchParams.get('status') ?? ''
	const configurableOnly = searchParams.get('configurable') === '1'
	// What is typed shows at once; the URL follows a moment later, and wins when it changes.
	const urlQuery = searchParams.get('q') ?? ''
	const [query, setQuery] = useState(urlQuery)
	const [seenUrlQuery, setSeenUrlQuery] = useState(urlQuery)
	if (seenUrlQuery !== urlQuery) {
		setSeenUrlQuery(urlQuery)
		setQuery(urlQuery)
	}
	const setFilterParam = (key: 'status' | 'q' | 'configurable', value: string) => {
		setSearchParams(
			(prev) => {
				const next = new URLSearchParams(prev)
				if (value === '') next.delete(key)
				else next.set(key, value)
				return next
			},
			{ replace: true, preventScrollReset: true },
		)
	}
	// Derive selection from React Router's searchParams so revalidation and epoch reloads keep `?plugin=`.
	const urlPlugin = searchParams.get('plugin') ?? ''
	const selectedId = urlPlugin !== '' && plugins.some((p) => p.id === urlPlugin) ? urlPlugin : null
	const mainRef = useRef<HTMLDivElement>(null)
	const listRef = useRef<HTMLElement>(null)
	const leaveList = usePluginPanes(mainRef, listRef, selectedId)
	useSmoothScroll(mainRef)
	useSmoothScroll(listRef)
	const [configDirty, setConfigDirty] = useState(false)
	// Set while a change made here reloads the page or takes the plugin away.
	const leaving = useRef(false)

	const [optimisticEnabled, setOptimisticEnabled] = useState<Record<string, boolean>>({})
	const [togglingId, setTogglingId] = useState<string | null>(null)
	const [deletingSecret, setDeletingSecret] = useState<{ pluginId: string; key: string } | null>(
		null,
	)
	const [disablingPlugin, setDisablingPlugin] = useState<AdminPluginRecord | null>(null)
	const [installNotice, setInstallNotice] = useState<string | null>(null)
	const [feedbackByPlugin, setFeedbackByPlugin] = useState<Record<string, PluginFeedback>>({})
	const adminSudo = useAdminSudo(sudo, sudoCallback)
	useEffect(() => {
		adminSudo.setBeforeOidc(() => {
			if (!selectedId || !draftGetterRef.current) return
			savePluginConfigDraft(selectedId, draftGetterRef.current())
		})
		return () => adminSudo.setBeforeOidc(null)
	}, [adminSudo, selectedId])

	// An open detail is one entry in the history, whichever plugin it shows: back closes it.
	const fromList = openedFromList(location.state)
	const openPlugin = (id: string) => {
		if (selectedId === null) leaveList()
		setSearchParams(
			(prev) => {
				const next = new URLSearchParams(prev)
				next.set('plugin', id)
				return next
			},
			{
				replace: selectedId !== null,
				state: selectedId === null || fromList ? OPENED_FROM_LIST : null,
				preventScrollReset: true,
			},
		)
	}
	const dropPlugin = useCallback(
		() =>
			setSearchParams(
				(prev) => {
					const next = new URLSearchParams(prev)
					next.delete('plugin')
					return next
				},
				{ replace: true, preventScrollReset: true },
			),
		[setSearchParams],
	)
	const closePlugin = useCallback(() => {
		if (fromList) void navigate(-1)
		else dropPlugin()
	}, [fromList, navigate, dropPlugin])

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
			closePlugin()
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [selectedId, disablingPlugin, deletingSecret, closePlugin])

	const titleOf = useCallback(
		(plugin: AdminPluginRecord) => {
			const catalog = getPluginMeta(plugin.id)
			if (catalog) return i18n._(catalog.title)
			return localizedTitle(plugin.installed?.title, i18n.locale) ?? plugin.id
		},
		[i18n],
	)

	const filtered = useMemo(() => {
		const trimmed = query.trim().toLowerCase()
		return plugins.filter((plugin) => {
			if (statusFilter !== '' && plugin.status !== statusFilter) return false
			const hasSchema = plugin.configSchema !== undefined && plugin.configSchema !== null
			if (configurableOnly && !hasSchema) return false
			if (trimmed === '') return true
			const meta = getPluginMeta(plugin.id)
			const title = titleOf(plugin).toLowerCase()
			const description = meta ? i18n._(meta.description).toLowerCase() : ''
			return (
				plugin.id.toLowerCase().includes(trimmed) ||
				title.includes(trimmed) ||
				description.includes(trimmed) ||
				(plugin.provides?.toLowerCase().includes(trimmed) ?? false) ||
				(plugin.source?.toLowerCase().includes(trimmed) ?? false)
			)
		})
	}, [plugins, query, statusFilter, configurableOnly, i18n, titleOf])

	const selectedPlugin =
		selectedId !== null ? (plugins.find((p) => p.id === selectedId) ?? null) : null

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

	/** Loads the new state. That may reload the page (the plugin set changed), which keeps `message`. */
	const refreshAfterChange = async (pluginId: string | null, message: string) => {
		leaving.current = true
		try {
			await keepNoticeAcrossReload({ pluginId, message }, () => revalidator.revalidate())
		} finally {
			leaving.current = false
		}
	}

	useEffect(() => {
		const notice = takeReloadNotice()
		if (notice === null) return
		const { pluginId, message } = notice
		// oxlint-disable-next-line react/set-state-in-effect -- the server cannot read session storage, so this waits for hydration; it runs once.
		if (pluginId === null) setInstallNotice(message)
		else setFeedbackByPlugin((prev) => ({ ...prev, [pluginId]: { tone: 'success', message } }))
	}, [])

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
		const result = await mutateAdminRuntimeJson<{ plugin?: AdminPluginRecord }>(
			`/admin/plugins/${encodeURIComponent(plugin.id)}/${action}`,
			{ method: 'POST' },
		)
		if (!result.ok) {
			clearOptimistic(plugin.id)
			setTogglingId(null)
			if (result.sudoRequired) {
				adminSudo.requestChallenge(() => togglePlugin(plugin, nextEnabled))
				setPluginFeedback(plugin.id, {
					tone: 'warning',
					sudoRequired: true,
					message: describeAdminRuntimeError(i18n, result),
				})
				return
			}
			setPluginFeedback(plugin.id, {
				tone: 'danger',
				message: describeAdminRuntimeError(i18n, result, t`切换插件状态失败，请稍后再试`),
			})
			return
		}
		const returnedStatus = result.data?.plugin?.status
		const failedStart =
			nextEnabled && (returnedStatus === 'failed' || returnedStatus === 'missing-deps')
		const message = failedStart
			? returnedStatus === 'missing-deps'
				? t`插件已标记启用，但缺少依赖`
				: t`插件已标记启用，但启动失败`
			: nextEnabled
				? t`插件已启用`
				: t`插件已停用`
		const tone: PluginFeedback['tone'] = failedStart ? 'warning' : 'success'
		await refreshAfterChange(plugin.id, message)
		clearOptimistic(plugin.id)
		setTogglingId(null)
		setPluginFeedback(plugin.id, { tone, message })
	}

	const deletePluginSecret = async (pluginId: string, secretKey: string) => {
		setPluginFeedback(pluginId, undefined)
		const result = await mutateAdminRuntimeJson<unknown>(
			`/admin/plugins/${encodeURIComponent(pluginId)}/secrets/${encodeURIComponent(secretKey)}`,
			{ method: 'DELETE' },
		)
		if (!result.ok) {
			if (result.sudoRequired) {
				const message = describeAdminRuntimeError(i18n, result)
				adminSudo.requestChallenge(() => {
					void deletePluginSecret(pluginId, secretKey).catch(() => undefined)
				})
				setPluginFeedback(pluginId, {
					tone: 'warning',
					sudoRequired: true,
					message,
				})
				throw new Error(message)
			}
			const message = describeAdminRuntimeError(i18n, result, t`删除密钥失败，请稍后再试`)
			setPluginFeedback(pluginId, { tone: 'danger', message })
			throw new Error(message)
		}
		const message = t`密钥 ${secretKey} 已删除`
		await refreshAfterChange(pluginId, message)
		setPluginFeedback(pluginId, { tone: 'success', message })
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
				const message = describeAdminRuntimeError(i18n, result)
				const retry = meta.retry
				adminSudo.requestChallenge(retry ? () => retry() : undefined)
				setPluginFeedback(plugin.id, {
					tone: 'warning',
					sudoRequired: true,
					message,
				})
				return { ok: false, error: message, sudoRequired: true }
			}
			if (result.code === 'revision_conflict') {
				void revalidator.revalidate()
				return { ok: false, error: describeAdminRuntimeError(i18n, result) }
			}
			if (result.code === 'SECRET_REENTRY_REQUIRED') {
				return {
					ok: false,
					error: describeAdminRuntimeError(i18n, result),
					...(result.field ? { field: result.field } : {}),
					...(result.secret ? { secret: result.secret } : {}),
				}
			}
			return {
				ok: false,
				error: describeAdminRuntimeError(i18n, result, t`保存插件配置失败，请稍后再试`),
			}
		}
		await refreshAfterChange(plugin.id, t`配置已保存`)
		return { ok: true }
	}

	// A list that cannot be trusted stands above the plugins; otherwise it keeps out of their way.
	const safetyAlarmed = safetyList !== null && (safetyList.error !== null || safetyList.expired)
	const safetyPanel = (
		<fieldset disabled={configDirty} className="m-0 min-w-0 border-0 p-0">
			<SafetyListPanel
				list={safetyList}
				unlocked={adminSudo.status.active}
				onSudoRequired={adminSudo.requestChallenge}
				onChanged={async (message) => {
					setInstallNotice(message)
					await refreshAfterChange(null, message)
				}}
			/>
		</fieldset>
	)

	const filteredCount = filtered.length
	const totalCount = plugins.length

	const renderDetailPanel = (plugin: AdminPluginRecord) => {
		const statusInfo = STATUS_META[plugin.status] ?? UNKNOWN_STATUS_META
		const isProtected = plugin.protected === true
		const hasSchema = plugin.configSchema !== undefined && plugin.configSchema !== null
		const missingDeps = plugin.missing ?? plugin.missingDependencies ?? []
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
								<h2 className="text-ink-strong text-heading font-bold lg:hidden">
									{titleOf(plugin)}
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
							{plugin.loaded !== false && effectiveEnabled && plugin.status === 'missing-deps' && (
								<Button
									type="button"
									size="sm"
									tone="primary"
									isPending={toggling}
									isDisabled={(togglingId !== null && !toggling) || configDirty}
									onPress={() => void togglePlugin(plugin, true)}
								>
									<Trans>启动</Trans>
								</Button>
							)}
							{plugin.loaded !== false && (
								<Button
									type="button"
									size="sm"
									tone={effectiveEnabled ? 'secondary' : 'primary'}
									isPending={toggling}
									// Switching a plugin may reload the page, and unsaved settings with it.
									isDisabled={
										(effectiveEnabled && isProtected) ||
										(togglingId !== null && !toggling) ||
										configDirty
									}
									{...(configDirty ? { title: t`请先保存或重置配置` } : {})}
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
							)}
							<IconButton size="sm" label={t`关闭详情（Esc）`} onPress={closePlugin}>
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
								{feedback.sudoRequired && <AdminSudoButton sudo={adminSudo} />}
							</div>
						</Notice>
					)}

					{plugin.installed && (
						<Advisories
							advisories={plugin.installed.advisories}
							quarantined={plugin.installed.quarantined}
						/>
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

					{plugin.loaded === false && plugin.safeMode && !plugin.error && (
						<Notice tone="warning">
							<Trans>安全模式下不加载已安装的插件</Trans>
						</Notice>
					)}

					<PageConflicts conflicts={pageConflicts[plugin.id] ?? []} />

					{hasSchema && plugin.configSchema ? (
						<PluginConfigForm
							key={plugin.id}
							pluginId={plugin.id}
							schema={plugin.configSchema}
							initialValue={plugin.configValue ?? undefined}
							configuredSecrets={plugin.secretKeys ?? []}
							revision={plugin.configRevision}
							onSubmit={(value, meta) => savePluginConfig(plugin, value, meta)}
							onDirtyChange={setConfigDirty}
							draftGetterRef={draftGetterRef}
						/>
					) : (
						<Notice tone="info">
							<Trans>无可编辑配置</Trans>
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
											isDisabled={configDirty}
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

					{plugin.installed && (
						<fieldset disabled={configDirty} className="m-0 min-w-0 border-0 p-0">
							<InstalledVersions
								pluginId={plugin.id}
								installed={plugin.installed}
								onSudoRequired={() => {
									adminSudo.requestChallenge()
									setPluginFeedback(plugin.id, {
										tone: 'warning',
										sudoRequired: true,
										message: t`请先验证身份，再重试`,
									})
								}}
								onChanged={async (message, uninstalled) => {
									setPluginFeedback(
										plugin.id,
										uninstalled ? undefined : { tone: 'success', message },
									)
									setInstallNotice(uninstalled ? message : null)
									if (uninstalled) {
										leaving.current = true
										forceNextRevalidate = true
										const nextParams = new URLSearchParams(searchParams)
										nextParams.delete('plugin')
										const nextQuery = nextParams.toString()
										const nextPath =
											nextQuery === '' ? '/admin/plugins' : `/admin/plugins?${nextQuery}`
										try {
											await keepNoticeAcrossReload({ pluginId: null, message }, async () => {
												if (searchParams.has('plugin')) {
													await navigate(nextPath, { replace: true, preventScrollReset: true })
												} else {
													await revalidator.revalidate()
												}
											})
										} finally {
											forceNextRevalidate = false
											leaving.current = false
										}
										return
									}
									await refreshAfterChange(plugin.id, message)
								}}
							/>
						</fieldset>
					)}
				</div>
			</Panel>
		)
	}

	const installLinks =
		installAvailable &&
		(hasMarket ? (
			<>
				<ButtonLink to="/admin/market" size="sm" tone="primary">
					<Trans>插件市场</Trans>
				</ButtonLink>
				<ButtonLink to="/admin/plugins/install" size="sm">
					<Trans>按包名安装</Trans>
				</ButtonLink>
			</>
		) : (
			<ButtonLink to="/admin/plugins/install" size="sm" tone="primary">
				<Trans>安装插件</Trans>
			</ButtonLink>
		))

	return (
		<>
			<NestedPanes
				label={t`插件列表`}
				open={selectedPlugin !== null}
				asideRef={listRef}
				mainRef={mainRef}
				aside={
					<>
						<PaneBar>
							<h2 className="text-ink-strong min-w-0 flex-1 truncate text-heading font-bold">
								<Trans>插件</Trans>
							</h2>
						</PaneBar>
						{installLinks && (
							<div className="mb-2 flex flex-wrap items-center gap-2">{installLinks}</div>
						)}
						<div className="mb-2 flex flex-wrap items-center gap-2">
							<input
								type="search"
								value={query}
								onChange={(event) => {
									const next = event.currentTarget.value
									setQuery(next)
									setFilterParam('q', next)
								}}
								aria-label={t`搜索插件`}
								placeholder={t`搜索插件`}
								className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-full min-w-0 border outline-none"
							/>
							<NativeSelect
								value={statusFilter}
								aria-label={t`按状态筛选`}
								className="min-w-0 flex-1"
								onChange={(event) => {
									const next = event.currentTarget.value
									setFilterParam('status', next)
								}}
							>
								<option value="">{t`全部状态`}</option>
								<option value="running">{t`运行中`}</option>
								<option value="failed">{t`失败`}</option>
								<option value="missing-deps">{t`缺依赖`}</option>
								<option value="stopped">{t`已停止`}</option>
								<option value="registered">{t`已注册`}</option>
								<option value="quarantined">{t`安全停用`}</option>
							</NativeSelect>
							<button
								type="button"
								aria-pressed={configurableOnly}
								onClick={() => {
									const next = !configurableOnly
									setFilterParam('configurable', next ? '1' : '')
								}}
								className={`flex h-control cursor-pointer items-center gap-1.5 rounded-[2px] border px-3 text-meta whitespace-nowrap ${
									configurableOnly
										? 'border-accent bg-selected text-ink-strong font-bold'
										: 'border-line bg-page text-ink-weak hover:border-ink-weak hover:text-ink-strong'
								}`}
							>
								<SlidersHorizontal aria-hidden size={14} />
								<Trans>仅可配置</Trans>
							</button>
							<p className="text-ink-faint w-full text-meta tabular-nums">
								{t`${filteredCount} / ${totalCount} 个插件 · epoch ${epoch}`}
							</p>
						</div>
						{filtered.length === 0 ? (
							<p className="text-ink-weak py-10 text-center text-ui">
								<Trans>没有匹配的插件</Trans>
							</p>
						) : (
							<ul className="max-lg:divide-line-soft -mx-4 max-lg:divide-y lg:-mx-2 lg:space-y-0.5">
								{filtered.map((plugin) => {
									const statusInfo = STATUS_META[plugin.status] ?? UNKNOWN_STATUS_META
									const isSelected = selectedId === plugin.id
									const hasSchema =
										plugin.configSchema !== undefined && plugin.configSchema !== null
									const hasIssue =
										Boolean(plugin.error) ||
										(plugin.missingDependencies?.length ?? 0) > 0 ||
										(plugin.installed?.advisories ?? []).some(({ level }) => level !== 'abandoned')
									const catalog = getPluginMeta(plugin.id)
									return (
										<li key={plugin.id}>
											<button
												type="button"
												aria-current={isSelected ? 'true' : undefined}
												data-plugin-row={plugin.id}
												onClick={() => {
													if (!isSelected) openPlugin(plugin.id)
												}}
												className={`flex w-full scroll-mt-[calc(var(--h-pane-bar)+8px)] cursor-pointer items-start gap-2.5 rounded-[2px] px-4 py-2.5 text-left lg:px-2 lg:py-2 ${
													isSelected ? 'bg-selected' : 'hover:bg-hover active:bg-pressed'
												}`}
											>
												<span
													aria-hidden
													title={i18n._(statusInfo.label)}
													className={`mt-1.5 size-2 shrink-0 rounded-full ${hasIssue ? 'bg-danger' : statusInfo.dot}`}
												/>
												<span className="min-w-0 flex-1">
													<span className="flex items-baseline gap-1.5">
														<span className="text-ink-strong shrink-0 text-ui font-bold">
															{titleOf(plugin)}
														</span>
														<span className="text-ink-faint min-w-0 truncate font-mono text-micro">
															{plugin.id}
														</span>
													</span>
													<span className="text-ink-weak mt-0.5 block truncate text-meta">
														{catalog ? i18n._(catalog.description) : (plugin.provides ?? '')}
													</span>
												</span>
												{hasIssue || plugin.status !== 'running' ? (
													<Tag tone={hasIssue ? 'danger' : statusInfo.tone}>
														{i18n._(statusInfo.label)}
													</Tag>
												) : (
													hasSchema && (
														<SlidersHorizontal
															role="img"
															aria-label={t`可配置`}
															size={13}
															className="text-ink-faint mt-1 shrink-0"
														/>
													)
												)}
											</button>
										</li>
									)
								})}
							</ul>
						)}
					</>
				}
			>
				<PaneBar>
					<p className="text-ink-strong truncate text-heading font-bold">
						{selectedPlugin === null ? t`概览` : titleOf(selectedPlugin)}
					</p>
				</PaneBar>
				<div className="flex flex-col gap-4">
					{safeMode && (
						<Notice tone="warning" icon={ShieldAlert}>
							<Trans>安全模式：热变更受限</Trans>
						</Notice>
					)}

					{restartSuggested && (
						<Notice tone="warning" icon={RotateCw}>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span>
									<Trans>存在需重启生效的变更</Trans>
								</span>
								<StageLink
									to="/admin/ops"
									className="text-ink-strong text-meta font-bold underline"
								>
									<Trans>前往运维页</Trans>
								</StageLink>
							</div>
						</Notice>
					)}

					<AdminSudoPanel sudo={adminSudo} />
					{installNotice && <Notice tone="success">{installNotice}</Notice>}
					{safetyAlarmed && safetyPanel}

					{selectedPlugin === null ? (
						<>
							{core && forum && (
								<fieldset disabled={configDirty} className="m-0 min-w-0 border-0 p-0 empty:hidden">
									<ReplacementChoices
										running={forum.extensions}
										choices={forum.replacements}
										onSave={async (replacements) => {
											const saved = await savePluginConfig(
												core,
												{ ...core.configValue, replacements },
												{ revision: core.configRevision, secrets: {}, changedSecretKeys: [] },
											)
											return saved.ok ? null : saved.error
										}}
									/>
								</fieldset>
							)}
							{!safetyAlarmed && safetyPanel}
							<div className="max-lg:hidden">
								<EmptyState icon={Puzzle} title={t`选择一个插件`} />
							</div>
						</>
					) : (
						// Keyed by plugin, so each one opens as new.
						<div key={selectedPlugin.id} className="flex flex-col gap-3">
							<div className="lg:hidden">
								<Button type="button" size="sm" tone="ghost" onPress={closePlugin}>
									<ArrowLeft aria-hidden size={14} />
									<Trans>返回插件列表</Trans>
								</Button>
							</div>
							{renderDetailPanel(selectedPlugin)}
						</div>
					)}
				</div>
			</NestedPanes>

			<LeaveGuard
				dirty={configDirty}
				released={leaving}
				leaves={({ currentLocation, nextLocation }) =>
					currentLocation.pathname !== nextLocation.pathname ||
					new URLSearchParams(currentLocation.search).get('plugin') !==
						new URLSearchParams(nextLocation.search).get('plugin')
				}
				onDiscard={() => setConfigDirty(false)}
			/>

			<ConfirmDialog
				isOpen={disablingPlugin !== null}
				onOpenChange={(open) => {
					if (!open) setDisablingPlugin(null)
				}}
				title={disablingPlugin ? t`停用插件 ${disablingPlugin.id}？` : t`停用插件？`}
				body={
					disablingPlugin && (disablingPlugin.dependents?.length ?? 0) > 0
						? t`以下依赖它的运行中插件也会一并停止：${disablingPlugin.dependents!.join('、')}`
						: undefined
				}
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
		</>
	)
}

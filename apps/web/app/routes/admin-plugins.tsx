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
import { jumpPaneTo } from '../components/stage/smooth-scroll'
import { StageLink } from '../components/stage/stage'
import {
	Button,
	ButtonLink,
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
	mutateAdminRuntimeJson,
	type AdminPluginRecord,
	type AdminPluginsResponse,
	type AdminPluginStatus,
	type AdminSudoStatus,
} from '../lib/admin-p4'
import { NARROW_QUERY } from '../lib/media'
import { installedPageConflicts } from '../lib/page-conflicts.server'
import { localizedTitle } from '../lib/plugin-install'
import { NO_PLUGIN_SAFETY, type PluginSafety } from '../lib/plugin-safety'
import { keepNoticeAcrossReload, takeReloadNotice } from '../lib/reload-notice'
import { onlyPanelChanged } from '../lib/revalidate'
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

/** Selecting a plugin shows data the page already has, so it stays instant. */
export function shouldRevalidate(args: ShouldRevalidateFunctionArgs): boolean {
	return onlyPanelChanged(args) ? false : args.defaultShouldRevalidate
}

/** Marks a history entry whose predecessor is this page with no plugin open. */
const OPENED_FROM_LIST = { pluginOpenedFromList: true } as const

function openedFromList(state: unknown): boolean {
	return typeof state === 'object' && state !== null && 'pluginOpenedFromList' in state
}

/** What the page scrolls in: its pane on wide screens, the window on narrow ones. */
function scrollerOf(content: HTMLElement): HTMLElement {
	const pane = window.matchMedia(NARROW_QUERY).matches
		? null
		: content.closest<HTMLElement>('[data-page-pane]')
	return pane ?? document.documentElement
}

function scrollTo(scroller: HTMLElement, top: number): void {
	if (scroller === document.documentElement) window.scrollTo({ top, behavior: 'instant' })
	else jumpPaneTo(scroller, top)
}

/**
 * Keeps the reader's place while the grid of plugins turns into a narrow list beside a detail and
 * back: the row they pressed stays under the pointer, and closing returns the grid as it was. On
 * narrow screens the detail takes the page, from its own top.
 */
function usePluginScroll(content: RefObject<HTMLElement | null>, selectedId: string | null) {
	const pressed = useRef<{ id: string; top: number } | null>(null)
	const gridTop = useRef<number | null>(null)
	const previous = useRef(selectedId)
	useLayoutEffect(() => {
		const from = previous.current
		previous.current = selectedId
		const element = content.current
		if (element === null || from === selectedId) return
		const scroller = scrollerOf(element)
		const rowOf = (id: string) =>
			element.querySelector<HTMLElement>(`[data-plugin-row="${CSS.escape(id)}"]`)
		if (selectedId === null) {
			if (gridTop.current !== null) scrollTo(scroller, gridTop.current)
			else if (from !== null) rowOf(from)?.scrollIntoView({ block: 'center' })
			return
		}
		if (window.matchMedia(NARROW_QUERY).matches) {
			const detail = element.querySelector<HTMLElement>('[data-plugin-detail]')
			if (detail === null) return
			const header = document.querySelector<HTMLElement>('header')?.offsetHeight ?? 0
			scrollTo(scroller, window.scrollY + detail.getBoundingClientRect().top - header - 12)
			return
		}
		if (from !== null) return
		const row = rowOf(selectedId)
		if (row === null) return
		if (pressed.current?.id !== selectedId) row.scrollIntoView({ block: 'nearest' })
		else {
			const moved = row.getBoundingClientRect().top - pressed.current.top
			scrollTo(scroller, scroller.scrollTop + moved)
		}
		pressed.current = null
	}, [content, selectedId])
	// Where the grid is scrolled to, while it is the grid.
	useLayoutEffect(() => {
		const element = content.current
		if (element === null || selectedId !== null) return undefined
		const scroller = scrollerOf(element)
		const target = scroller === document.documentElement ? window : scroller
		const record = () => {
			gridTop.current = scroller.scrollTop
		}
		record()
		target.addEventListener('scroll', record, { passive: true })
		return () => target.removeEventListener('scroll', record)
	}, [content, selectedId])
	return useCallback((id: string, row: HTMLElement) => {
		pressed.current = { id, top: row.getBoundingClientRect().top }
	}, [])
}

export async function loader({ request, context }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const initialStatus = url.searchParams.get('status') ?? ''
	const initialQuery = url.searchParams.get('q') ?? ''
	const initialPlugin = url.searchParams.get('plugin') ?? ''
	const sudoCallback = url.searchParams.get('sudo')
	const [result, sudoResult, safetyResult] = await Promise.all([
		fetchAdminRuntimeJson<AdminPluginsResponse>(request, '/admin/plugins'),
		fetchAdminRuntimeJson<AdminSudoStatus>(request, '/admin/sudo'),
		fetchAdminRuntimeJson<PluginSafety>(request, '/admin/plugin-safety'),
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
		pageConflicts: result.ok ? await installedPageConflicts(context.get(pluxumServerContext)) : {},
		installAvailable: result.ok ? result.value.installAvailable === true : false,
		safetyList: (safetyResult.ok ? safetyResult.value : NO_PLUGIN_SAFETY).list,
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
	const location = useLocation()
	const navigate = useNavigate()
	const [searchParams, setSearchParams] = useSearchParams()
	const {
		available,
		epoch,
		safeMode,
		restartSuggested,
		plugins,
		pageConflicts,
		installAvailable,
		safetyList,
		sudo,
		sudoCallback,
		initialStatus,
		initialQuery,
	} = loaderData
	const forum = useRouteLoaderData<typeof rootLoader>('root')?.meta
	const core = plugins.find((plugin) => plugin.id === 'core')
	const [query, setQuery] = useState(initialQuery)
	const [statusFilter, setStatusFilter] = useState(initialStatus)
	const [configurableOnly, setConfigurableOnly] = useState(searchParams.get('configurable') === '1')
	const draftGetterRef = useRef<(() => Record<string, unknown>) | null>(null)
	// Keep searchParams in sync when navigating from overview links or refreshing.
	const urlStatus = searchParams.get('status') ?? ''
	const urlQuery = searchParams.get('q') ?? ''
	const urlConfigurable = searchParams.get('configurable') === '1'
	useEffect(() => {
		setStatusFilter(urlStatus)
		setQuery(urlQuery)
		setConfigurableOnly(urlConfigurable)
	}, [urlStatus, urlQuery, urlConfigurable])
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
	const contentRef = useRef<HTMLDivElement>(null)
	const pressRow = usePluginScroll(contentRef, selectedId)
	// Neither layout animates in on arrival, only when one takes the other's place.
	const [arrivedSplit] = useState(selectedId !== null)
	const [switched, setSwitched] = useState(false)
	if (!switched && arrivedSplit !== (selectedId !== null)) setSwitched(true)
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
	const openPlugin = (id: string, row: HTMLElement) => {
		pressRow(id, row)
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
					message: t`需验证身份：${result.message}`,
				})
				return
			}
			if (result.unavailable) {
				setPluginFeedback(plugin.id, {
					tone: 'info',
					message: t`接口未接入`,
				})
				return
			}
			setPluginFeedback(plugin.id, {
				tone: 'danger',
				message: result.message || t`切换插件状态失败，请稍后再试`,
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
				const message = t`需验证身份：${result.message}`
				adminSudo.requestChallenge()
				setPluginFeedback(pluginId, {
					tone: 'warning',
					sudoRequired: true,
					message,
				})
				throw new Error(message)
			}
			if (result.unavailable) {
				const message = t`接口未接入`
				setPluginFeedback(pluginId, { tone: 'info', message })
				throw new Error(message)
			}
			const message = result.message || t`删除密钥失败，请稍后再试`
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
				const message = t`需验证身份：${result.message}`
				adminSudo.requestChallenge()
				setPluginFeedback(plugin.id, {
					tone: 'warning',
					sudoRequired: true,
					message,
				})
				return { ok: false, error: message }
			}
			if (result.code === 'revision_conflict') {
				void revalidator.revalidate()
				return { ok: false, error: result.message }
			}
			if (result.code === 'SECRET_REENTRY_REQUIRED') {
				return {
					ok: false,
					error: result.message,
					...(result.field ? { field: result.field } : {}),
					...(result.secret ? { secret: result.secret } : {}),
				}
			}
			if (result.unavailable) {
				return {
					ok: false,
					error: t`接口未接入`,
				}
			}
			return {
				ok: false,
				error: result.message || t`保存插件配置失败，请稍后再试`,
			}
		}
		await refreshAfterChange(plugin.id, t`配置已保存`)
		return { ok: true }
	}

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
								<h2 className="text-ink-strong text-heading font-bold">{titleOf(plugin)}</h2>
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
										dropPlugin()
									}
									await refreshAfterChange(uninstalled ? null : plugin.id, message)
								}}
							/>
						</fieldset>
					)}
				</div>
			</Panel>
		)
	}

	return (
		<div ref={contentRef} className="flex flex-col gap-4">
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
						<StageLink to="/admin/ops" className="text-ink-strong text-meta font-bold underline">
							<Trans>前往运维页</Trans>
						</StageLink>
					</div>
				</Notice>
			)}

			{!available ? (
				<EmptyState icon={Puzzle} title={t`插件管理接口尚未接入`} />
			) : (
				<>
					<AdminSudoPanel sudo={adminSudo} />
					{installNotice && <Notice tone="success">{installNotice}</Notice>}
					{core && forum && (
						<fieldset disabled={configDirty} className="m-0 min-w-0 border-0 p-0">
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

					<fieldset disabled={configDirty} className="m-0 min-w-0 border-0 p-0">
						<SafetyListPanel
							list={safetyList}
							unlocked={adminSudo.status.active}
							unlockButton={<AdminSudoButton sudo={adminSudo} />}
							onChanged={async (message) => {
								setInstallNotice(message)
								await refreshAfterChange(null, message)
							}}
						/>
					</fieldset>

					<div className="flex flex-wrap items-center gap-2">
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
							className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 basis-56 border outline-none"
						/>
						<NativeSelect
							value={statusFilter}
							aria-label={t`按状态筛选`}
							className="w-32"
							onChange={(event) => {
								const next = event.currentTarget.value
								setStatusFilter(next)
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
								setConfigurableOnly(next)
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
						<span className="text-ink-faint ml-auto text-meta tabular-nums">
							{t`${filteredCount} / ${totalCount} 个插件 · epoch ${epoch}`}
						</span>
						{installAvailable && (
							<ButtonLink to="/admin/plugins/install" size="sm" tone="primary">
								<Trans>安装插件</Trans>
							</ButtonLink>
						)}
					</div>

					{filtered.length === 0 ? (
						<EmptyState icon={Puzzle} title={t`没有匹配的插件`} />
					) : (
						<div className="relative flex flex-col lg:flex-row lg:items-start">
							{/* A grid on its own, a narrow list beside a detail. The two take each other's place at
							    once and fade in: cards squeezed from one into the other would rewrap all the way. */}
							<div
								className={`@container/plugins min-w-0 ${
									splitOpen
										? 'max-lg:hidden lg:w-[340px] lg:shrink-0 xl:w-[380px] 2xl:w-[410px]'
										: 'w-full'
								}`}
							>
								<ul
									className={
										splitOpen
											? `flex flex-col gap-1.5 ${switched ? 'animate-swap-list' : ''}`
											: `grid grid-cols-1 gap-2.5 @[620px]/plugins:grid-cols-2 @[980px]/plugins:grid-cols-3 ${switched ? 'animate-swap-grid' : ''}`
									}
								>
									{filtered.map((plugin) => {
										const statusInfo = STATUS_META[plugin.status] ?? UNKNOWN_STATUS_META
										const isProtected = plugin.protected === true
										const isSelected = selectedId === plugin.id
										const hasSchema =
											plugin.configSchema !== undefined && plugin.configSchema !== null
										const hasIssue =
											Boolean(plugin.error) ||
											(plugin.missingDependencies?.length ?? 0) > 0 ||
											(plugin.installed?.advisories ?? []).some(
												({ level }) => level !== 'abandoned',
											)
										const effectiveEnabled =
											optimisticEnabled[plugin.id] ??
											(plugin.enabled !== undefined ? plugin.enabled : plugin.status !== 'stopped')
										const catalog = getPluginMeta(plugin.id)
										const title = titleOf(plugin)
										const description = catalog ? i18n._(catalog.description) : undefined

										if (splitOpen) {
											return (
												<li key={plugin.id}>
													<button
														type="button"
														aria-current={isSelected ? 'true' : undefined}
														data-plugin-row={plugin.id}
														onClick={(event) => {
															if (isSelected) closePlugin()
															else openPlugin(plugin.id, event.currentTarget)
														}}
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
													data-plugin-row={plugin.id}
													onClick={(event) => openPlugin(plugin.id, event.currentTarget)}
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
														{description ?? plugin.provides ?? ''}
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

							{/* Keyed by plugin, so each one opens at its own top. */}
							{selectedPlugin && (
								<div
									key={selectedPlugin.id}
									data-plugin-detail
									className={`min-w-0 flex-1 lg:sticky lg:top-[calc(var(--h-pane-bar)+12px)] lg:ml-5 lg:max-h-[calc(100vh-var(--h-pane-bar)-32px)] lg:overflow-y-auto ${
										switched ? 'animate-panel-in' : ''
									}`}
								>
									<div className="flex flex-col gap-3">
										<div className="lg:hidden">
											<Button type="button" size="sm" tone="ghost" onPress={closePlugin}>
												<ArrowLeft aria-hidden size={14} />
												<Trans>返回插件列表</Trans>
											</Button>
										</div>
										{renderDetailPanel(selectedPlugin)}
									</div>
								</div>
							)}
						</div>
					)}
				</>
			)}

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
		</div>
	)
}

// One module's page: its switch, then whatever it has to set.

import { Trans, useLingui } from '@lingui/react/macro'
import { KeyRound, RotateCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { data, redirect, useNavigate, useRevalidator } from 'react-router'

import type { Route } from './+types/admin-plugin'
import { InstalledVersions } from '../components/admin/installed-versions'
import { localizedCategoryName } from '../components/admin/localized-fields'
import { hasSettings, ModuleConfig } from '../components/admin/module-config'
import { ModuleFacts } from '../components/admin/module-facts'
import { PageConflicts } from '../components/admin/page-conflicts'
import { savePluginConfigDraft } from '../components/admin/plugin-config-form'
import { Advisories } from '../components/admin/plugin-safety'
import { StatusDot, useStatusText } from '../components/admin/status-dot'
import { AdminSudoPanel, useAdminSudo } from '../components/admin/sudo-panel'
import { Toggle } from '../components/admin/toggle'
import { LeaveGuard } from '../components/leave-guard'
import { StageLink } from '../components/stage/stage'
import { Button, ConfirmDialog, Notice, Panel, Tag } from '@pluxum/ui'
import { getPluginMeta } from '../lib/admin-catalog'
import {
	CORE_MODULE,
	effectiveConfig,
	hasBoardFields,
	isModuleOn,
	moduleHealth,
	moduleProblem,
	onFlagOf,
	packageOf,
} from '../lib/admin-modules'
import {
	describeAdminRuntimeError,
	fetchAdminRuntimeJson,
	mutateAdminRuntimeJson,
	type AdminPluginRecord,
	type AdminPluginsResponse,
	type AdminSudoStatus,
	type JsonSchemaProperty,
} from '../lib/admin-p4'
import { forumApi } from '../lib/forum-api.server'
import { installedPageConflicts } from '../lib/page-conflicts.server'
import { localizedTitle } from '../lib/plugin-install'
import { keepNoticeAcrossReload, takeReloadNotice } from '../lib/reload-notice'
import { pluxumServerContext } from '../server-context'

export async function loader({ request, context, params }: Route.LoaderArgs) {
	if (params.pluginId === CORE_MODULE) throw redirect('/admin/site')
	const [result, sudoResult] = await Promise.all([
		fetchAdminRuntimeJson<AdminPluginsResponse>(request, '/admin/plugins'),
		fetchAdminRuntimeJson<AdminSudoStatus>(request, '/admin/sudo'),
	])
	if (!result.ok) {
		throw data(result.available ? result.message : `HTTP ${result.status}`, {
			status: result.status,
		})
	}
	const plugin = result.value.plugins.find((record) => record.id === params.pluginId)
	if (!plugin) throw data('Not Found', { status: 404 })
	const categories = hasBoardFields(plugin.configSchema)
		? await forumApi.adminCategories(request)
		: undefined
	return {
		plugin,
		plugins: result.value.plugins,
		safeMode: result.value.safeMode === true,
		restartSuggested: result.value.restartSuggested === true,
		boards: categories?.ok
			? categories.value.filter((category) => category.kind === 'board')
			: undefined,
		pageConflicts: await installedPageConflicts(context.get(pluxumServerContext)),
		sudo: sudoResult.ok ? sudoResult.value : { active: false, remainingMs: 0 },
		sudoCallback: new URL(request.url).searchParams.get('sudo'),
	}
}

export default function AdminPluginRoute({ loaderData }: Route.ComponentProps) {
	// Another module opens as a new page, not as this one with other values.
	return <ModulePage key={loaderData.plugin.id} {...loaderData} />
}

function ModulePage({
	plugin,
	plugins,
	safeMode,
	restartSuggested,
	boards,
	pageConflicts,
	sudo,
	sudoCallback,
}: Route.ComponentProps['loaderData']) {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const navigate = useNavigate()
	const adminSudo = useAdminSudo(sudo, sudoCallback)
	const statusText = useStatusText()
	const draftGetterRef = useRef<(() => Record<string, unknown>) | null>(null)
	// Set while a change made here reloads the page or takes the module away.
	const leaving = useRef(false)
	const [dirty, setDirty] = useState(false)
	const [busy, setBusy] = useState(false)
	const [asking, setAsking] = useState(false)
	const [deleting, setDeleting] = useState<string | null>(null)
	const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger'; message: string }>()

	useEffect(() => {
		adminSudo.setBeforeOidc(() => {
			if (draftGetterRef.current) savePluginConfigDraft(plugin.id, draftGetterRef.current())
		})
		return () => adminSudo.setBeforeOidc(null)
	}, [adminSudo, plugin.id])

	useEffect(() => {
		const notice = takeReloadNotice()
		if (notice?.pluginId !== plugin.id) return
		// oxlint-disable-next-line react/set-state-in-effect -- session storage is only there after hydration; runs once.
		setFeedback({ tone: 'success', message: notice.message })
	}, [plugin.id])

	const titleOf = (id: string) => {
		const meta = getPluginMeta(id)
		if (meta) return i18n._(meta.title)
		const record = plugins.find((other) => other.id === id)
		return localizedTitle(record?.installed?.title, i18n.locale) ?? id
	}
	const title = titleOf(plugin.id)
	const on = isModuleOn(plugin)
	const enabled = plugin.enabled ?? plugin.status !== 'stopped'
	const config = effectiveConfig(plugin.configSchema, plugin.configValue)
	const stopped = (plugin.dependents ?? []).filter(
		(id) => plugins.find((other) => other.id === id)?.enabled !== false,
	)

	const refresh = async (message: string) => {
		leaving.current = true
		try {
			await keepNoticeAcrossReload({ pluginId: plugin.id, message }, () => revalidator.revalidate())
		} finally {
			leaving.current = false
		}
		setFeedback({ tone: 'success', message })
	}

	const setModule = (next: boolean) =>
		mutateAdminRuntimeJson<{ plugin?: AdminPluginRecord }>(
			`/admin/plugins/${encodeURIComponent(plugin.id)}/${next ? 'enable' : 'disable'}`,
			{ method: 'POST' },
		)

	const failed = (
		result: Parameters<typeof describeAdminRuntimeError>[1] & { sudoRequired: boolean },
		retry: () => Promise<void>,
	) => {
		if (result.sudoRequired) adminSudo.requestChallenge(retry)
		else setFeedback({ tone: 'danger', message: describeAdminRuntimeError(i18n, result) })
		// Part of the change may have gone through.
		void revalidator.revalidate()
	}

	// A retry after sudo runs against what has been loaded since, not against what failed.
	const turnRef = useRef<(next: boolean) => Promise<void>>(async () => {})
	const turn = async (next: boolean) => {
		const flag = onFlagOf(plugin.configSchema)
		const retry = () => turnRef.current(next)
		setBusy(true)
		setFeedback(undefined)
		try {
			// The flag goes first, so a module that refuses it stays as it was.
			if (next && flag !== undefined && config[flag] !== true) {
				const result = await mutateAdminRuntimeJson<unknown>(
					`/admin/plugins/${encodeURIComponent(plugin.id)}/config`,
					{
						method: 'PUT',
						body: JSON.stringify({
							value: { ...config, [flag]: true },
							...(typeof plugin.configRevision === 'number'
								? { expectedRevision: plugin.configRevision }
								: {}),
						}),
					},
				)
				if (!result.ok) {
					failed(result, retry)
					return
				}
			}
			if (!next || !enabled || plugin.status === 'missing-deps') {
				const result = await setModule(next)
				if (!result.ok) {
					failed(result, retry)
					return
				}
				const status = result.data?.plugin?.status
				// It did not start; the tag and the notices below say why.
				if (next && (status === 'failed' || status === 'missing-deps')) {
					await revalidator.revalidate()
					return
				}
			}
			await refresh(next ? t`已打开` : t`已关闭`)
		} finally {
			setBusy(false)
		}
	}

	useEffect(() => {
		turnRef.current = turn
	})

	const deleteSecret = async (key: string) => {
		const result = await mutateAdminRuntimeJson<unknown>(
			`/admin/plugins/${encodeURIComponent(plugin.id)}/secrets/${encodeURIComponent(key)}`,
			{ method: 'DELETE' },
		)
		if (!result.ok) {
			failed(result, () => deleteSecret(key))
			return
		}
		await refresh(t`密钥 ${key} 已删除`)
	}

	const health = moduleHealth(plugin)
	const problem = moduleProblem(plugin)
	// What the light's words do not already say on the page below.
	const note =
		problem === 'no-smtp' || problem === 'no-api-key' ? statusText(health, problem) : undefined

	const choices = boards?.map((category) => ({
		slug: category.slug,
		name: localizedCategoryName(category, i18n.locale),
	}))
	const missing = plugin.missing ?? plugin.missingDependencies ?? []
	const names = new Intl.ListFormat(i18n.locale)
	const missingText = names.format(missing.map(titleOf))
	const stoppedText = names.format(stopped.map(titleOf))
	const secretKeys = plugin.secretKeys ?? []

	return (
		// Settings take the room there is; what the module is floats beside them.
		<div className="@container">
			<div className="flex flex-col gap-4 @4xl:flex-row @4xl:items-start">
				<div className="flex min-w-0 flex-1 flex-col gap-4">
					{safeMode && (
						<Notice tone="warning">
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
					<AdminSudoPanel sudo={adminSudo} quiet />

					<Panel className="border-line-soft flex items-center gap-3 border px-4 py-3">
						<div className="min-w-0 flex-1">
							<h2 className="text-ink-strong truncate text-ui font-bold max-lg:hidden">{t`启用`}</h2>
							{/* A phone has no pane head, so the name, light and package are here. */}
							<div className="lg:hidden">
								<p className="flex items-center gap-2">
									<span className="text-ink-strong truncate text-ui font-bold">{title}</span>
									<StatusDot health={health} problem={problem} />
								</p>
								<p className="text-ink-faint truncate font-mono text-meta">{packageOf(plugin)}</p>
							</div>
						</div>
						{plugin.status === 'failed' && <Tag tone="danger">{t`启动失败`}</Tag>}
						{plugin.status === 'missing-deps' && <Tag tone="warning">{t`缺依赖`}</Tag>}
						{plugin.status === 'missing-deps' && enabled && plugin.loaded !== false && (
							<Button
								type="button"
								size="sm"
								tone="primary"
								isPending={busy}
								isDisabled={busy || dirty}
								onPress={() => void turn(true)}
							>
								<Trans>启动</Trans>
							</Button>
						)}
						<Toggle
							on={on}
							label={t`启用 ${title}`}
							title={
								plugin.protected === true
									? t`核心模块，不能停用`
									: dirty
										? t`请先保存或重置配置`
										: undefined
							}
							disabled={plugin.protected === true || plugin.loaded === false || busy || dirty}
							onChange={(next) => {
								if (!next && stopped.length > 0) setAsking(true)
								else void turn(next)
							}}
						/>
					</Panel>

					{feedback && (
						<Notice tone={feedback.tone}>
							<span className="text-meta">{feedback.message}</span>
						</Notice>
					)}
					{note && (
						<Notice tone="warning">
							<span className="text-meta">{note}</span>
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
					{missing.length > 0 && (
						<Notice tone="warning">
							<span className="text-meta">{t`缺少依赖：${missingText}`}</span>
						</Notice>
					)}
					{safeMode && plugin.loaded === false && !plugin.error && (
						<Notice tone="warning">
							<span className="text-meta">
								<Trans>安全模式下不加载已安装的模块</Trans>
							</span>
						</Notice>
					)}
					<PageConflicts conflicts={pageConflicts[plugin.id] ?? []} />

					{hasSettings(plugin) && (
						<Panel className="border-line-soft border px-4 py-4">
							<ModuleConfig
								plugin={plugin}
								adminSudo={adminSudo}
								onSaved={refresh}
								onDirtyChange={setDirty}
								draftGetterRef={draftGetterRef}
								boards={choices}
							/>
						</Panel>
					)}

					{secretKeys.length > 0 && (
						<SecretList plugin={plugin} disabled={dirty} onDelete={setDeleting} />
					)}

					{plugin.installed && (
						<Panel className="border-line-soft flex flex-col gap-3 border px-4 py-4">
							{plugin.version && (
								<p className="text-ink-faint font-mono text-meta">{`v${plugin.version}`}</p>
							)}
							<fieldset disabled={dirty} className="m-0 min-w-0 border-0 p-0">
								<InstalledVersions
									pluginId={plugin.id}
									installed={plugin.installed}
									onSudoRequired={() => adminSudo.requestChallenge()}
									onChanged={async (message, uninstalled) => {
										if (!uninstalled) {
											await refresh(message)
											return
										}
										leaving.current = true
										await keepNoticeAcrossReload({ pluginId: null, message }, async () => {
											await navigate('/admin/plugins', { replace: true })
										})
									}}
								/>
							</fieldset>
						</Panel>
					)}
				</div>
				<ModuleFacts
					plugin={plugin}
					plugins={plugins}
					titleOf={titleOf}
					className="shrink-0 @4xl:sticky @4xl:top-[calc(var(--h-pane-bar)+20px)] @4xl:w-72"
				/>
			</div>

			<LeaveGuard
				dirty={dirty}
				released={leaving}
				onDiscard={() => setDirty(false)}
				leaves={({ currentLocation, nextLocation }) =>
					currentLocation.pathname !== nextLocation.pathname
				}
			/>
			<ConfirmDialog
				isOpen={asking}
				onOpenChange={setAsking}
				title={t`关闭「${title}」？`}
				body={t`同时停止：${stoppedText}`}
				confirmLabel={t`关闭`}
				onConfirm={async () => {
					await turn(false)
				}}
			/>
			<ConfirmDialog
				isOpen={deleting !== null}
				onOpenChange={(open) => {
					if (!open) setDeleting(null)
				}}
				title={t`删除密钥？`}
				body={deleting ?? undefined}
				confirmLabel={t`删除密钥`}
				onConfirm={async () => {
					if (deleting !== null) await deleteSecret(deleting)
				}}
			/>
		</div>
	)
}

/** Whether the form has the field a secret was typed into: its key is the field's path. */
function declaresField(schema: AdminPluginRecord['configSchema'], key: string): boolean {
	let node: JsonSchemaProperty | NonNullable<typeof schema> | undefined = schema ?? undefined
	for (const part of key.split('.')) node = node?.properties?.[part]
	return node !== undefined
}

function SecretList({
	plugin,
	disabled,
	onDelete,
}: {
	plugin: AdminPluginRecord
	disabled: boolean
	onDelete: (key: string) => void
}) {
	return (
		<Panel className="border-line-soft flex flex-col gap-2 border px-4 py-3">
			<div className="flex items-center gap-2">
				<KeyRound aria-hidden size={14} className="text-ink-weak" />
				<span className="text-ink-strong text-meta font-bold">
					<Trans>已配置密钥（只写）</Trans>
				</span>
			</div>
			<ul className="divide-line-soft divide-y">
				{(plugin.secretKeys ?? []).map((key) => (
					<li key={key} className="flex flex-wrap items-center justify-between gap-2 py-2">
						<span className="text-ink-strong font-mono text-meta">{key}</span>
						{!declaresField(plugin.configSchema, key) ? (
							<span className="text-ink-faint text-meta">
								<Trans>系统自动生成</Trans>
							</span>
						) : (
							<Button
								type="button"
								size="sm"
								tone="ghost"
								isDisabled={disabled}
								onPress={() => onDelete(key)}
							>
								<Trash2 aria-hidden size={13} />
								<Trans>删除密钥</Trans>
							</Button>
						)}
					</li>
				))}
			</ul>
		</Panel>
	)
}

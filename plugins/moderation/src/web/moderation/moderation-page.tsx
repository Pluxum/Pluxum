import type {
	ModerationLogDto,
	ModerationLogPageDto,
	ModerationQueuePageDto,
	ModerationQueueStatus,
	ModerationReportDto,
	ModerationReportStatus,
} from '@pluxum/domain'
import { loginHref } from '@pluxum/domain'
import {
	ArrowUpRight,
	ClipboardList,
	History,
	LogIn,
	ShieldAlert,
	ShieldCheck,
	Trash2,
} from 'lucide-react'
import { useState } from 'react'
import { useRevalidator } from 'react-router'
import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg, t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import { defineWebPluginPage, useMeta, UserAvatar, type WebPluginPageProps } from '@pluxum/sdk/web'
import {
	Button,
	ButtonAnchor,
	ButtonLink,
	ConfirmDialog,
	EmptyState,
	FormError,
	MetaItem,
	MetaList,
	PageHeader,
	Pager,
	Panel,
	postExtJson,
	SegmentIndicator,
	SegmentNav,
	StageLink,
	Tag,
	Timestamp,
	type TagTone,
} from '@pluxum/ui'

const EXT_ID = 'forum-moderation'

export type ModerationTab = 'queue' | 'logs'

export type ParsedModerationUrl = Readonly<{
	tab: ModerationTab
	status: ModerationQueueStatus
	page: number
}>

const QUEUE_STATUS_TABS: ReadonlyArray<
	Readonly<{ status: ModerationQueueStatus; label: MessageDescriptor }>
> = [
	{ status: 'open', label: msg`待处理` },
	{ status: 'resolved', label: msg`已处理` },
	{ status: 'dismissed', label: msg`已驳回` },
	{ status: 'all', label: msg`全部` },
]

const REPORT_STATUS_META: Readonly<
	Record<ModerationReportStatus, Readonly<{ label: MessageDescriptor; tone: TagTone }>>
> = {
	open: { label: msg`待处理`, tone: 'warning' },
	resolved: { label: msg`已处理`, tone: 'success' },
	dismissed: { label: msg`已驳回`, tone: 'neutral' },
}

const LOG_ACTION_META: Readonly<
	Record<string, Readonly<{ label: MessageDescriptor; tone: TagTone }>>
> = {
	'report.created': { label: msg`提交举报`, tone: 'warning' },
	'report.resolved': { label: msg`处理举报`, tone: 'success' },
	'report.resolved_deleted': { label: msg`处理并删除内容`, tone: 'danger' },
	'report.dismissed': { label: msg`驳回举报`, tone: 'neutral' },
	'user.banned': { label: msg`封禁账号`, tone: 'danger' },
	'user.unbanned': { label: msg`解除封禁`, tone: 'accent' },
}

function isQueueStatus(value: string | null): value is ModerationQueueStatus {
	return value === 'open' || value === 'resolved' || value === 'dismissed' || value === 'all'
}

/** Extracts active tab, status filter and page number from a `/moderation` URL. */
export function parseModerationUrl(url: URL): ParsedModerationUrl {
	const rawTab = url.searchParams.get('tab')
	const rawStatus = url.searchParams.get('status')
	const rawPage = url.searchParams.get('page') ?? ''
	return {
		tab: rawTab === 'logs' ? 'logs' : 'queue',
		status: isQueueStatus(rawStatus) ? rawStatus : 'open',
		page: /^[1-9]\d{0,5}$/.test(rawPage) ? Number(rawPage) : 1,
	}
}

/** Builds a `/moderation?...` filter URL omitting default parameters. */
export function buildModerationHref(
	tab: ModerationTab,
	status: ModerationQueueStatus = 'open',
): string {
	const params = new URLSearchParams()
	if (tab === 'logs') {
		params.set('tab', 'logs')
	} else if (status !== 'open') {
		params.set('status', status)
	}
	const qs = params.toString()
	return qs === '' ? '/moderation' : `/moderation?${qs}`
}

/** Builds a safe internal link to the reported post or thread. */
export function resolveReportTargetHref(
	report: Pick<ModerationReportDto, 'threadId' | 'postId'>,
): string {
	// The shortlink resolves a post id to its floor and page.
	return report.postId !== null ? `/t/${report.threadId}/${report.postId}` : `/t/${report.threadId}`
}

/** Maps a moderation audit log action code to a localized badge label and tone. */
export function formatModerationLogAction(
	i18n: I18n,
	actionCode: string,
): Readonly<{ label: string; tone: TagTone }> {
	const known = LOG_ACTION_META[actionCode]
	return known === undefined
		? { label: actionCode, tone: 'neutral' }
		: { label: i18n._(known.label), tone: known.tone }
}

/** What the page shows: who may see it, and the tab's page of reports or of log entries. */
export type ModerationPageData = Readonly<{
	access: 'signed-out' | 'denied' | 'staff'
	tab: ModerationTab
	status: ModerationQueueStatus
	queue: ModerationQueuePageDto | null
	logs: ModerationLogPageDto | null
}>

function ModerationPage({ data }: WebPluginPageProps<ModerationPageData>) {
	const auth = useMeta()?.auth
	const { t, i18n } = useLingui()
	const { access, tab, status, queue, logs } = data
	const queueTotal = queue?.total ?? 0

	if (access === 'signed-out') {
		return (
			<>
				<PageHeader title={t`审核队列`} />
				<EmptyState
					icon={LogIn}
					title={t`请先登录`}
					action={
						auth?.loginAvailable === true ? (
							<ButtonAnchor href={loginHref(auth, '/moderation')} tone="primary" size="sm">
								<Trans>登录</Trans>
							</ButtonAnchor>
						) : undefined
					}
				/>
			</>
		)
	}

	if (access === 'denied') {
		return (
			<>
				<PageHeader title={t`审核队列`} />
				<EmptyState
					icon={ShieldAlert}
					title={t`没有权限访问审核队列`}
					action={
						<ButtonLink to="/" tone="secondary" size="sm">
							<Trans>返回首页</Trans>
						</ButtonLink>
					}
				/>
			</>
		)
	}

	return (
		<>
			<PageHeader
				title={t`审核`}
				actions={
					<SegmentNav
						tabs
						label={t`审核视图`}
						name="moderation-tab"
						items={[
							{
								to: buildModerationHref('queue', status),
								active: tab === 'queue',
								content: (
									<>
										<ClipboardList aria-hidden size={13} />
										<span>
											<Trans>举报队列</Trans>
										</span>
										{queue !== null && queue.openCount > 0 && (
											<span className="tabular-nums">({queue.openCount})</span>
										)}
									</>
								),
							},
							{
								to: buildModerationHref('logs'),
								active: tab === 'logs',
								content: (
									<>
										<History aria-hidden size={13} />
										<span>
											<Trans>审核日志</Trans>
										</span>
									</>
								),
							},
						]}
					/>
				}
			/>

			{tab === 'queue' && queue !== null && (
				<section aria-label={t`举报列表`}>
					<div className="mb-4 flex flex-wrap items-center justify-between gap-2">
						<div
							role="group"
							aria-label={t`举报状态筛选`}
							className="border-line bg-panel isolate inline-flex flex-wrap rounded-[2px] border p-0.5 text-meta"
						>
							{QUEUE_STATUS_TABS.map((entry) => {
								const active = status === entry.status
								return (
									<StageLink
										key={entry.status}
										to={buildModerationHref('queue', entry.status)}
										aria-current={active ? 'true' : undefined}
										className={`relative flex items-center gap-1 rounded-[2px] px-2.5 py-1 ${
											active ? 'text-ink-strong font-bold' : 'text-ink-weak hover:text-ink-strong'
										}`}
									>
										{active && <SegmentIndicator name="moderation-status" />}
										<span>{i18n._(entry.label)}</span>
										{entry.status === 'open' && queue.openCount > 0 && (
											<span className="tabular-nums">({queue.openCount})</span>
										)}
									</StageLink>
								)
							})}
						</div>
						{queue.total > 0 && (
							<span className="text-ink-weak text-meta tabular-nums">{t`共 ${queueTotal} 条`}</span>
						)}
					</div>

					{queue.items.length === 0 ? (
						<EmptyState
							icon={ShieldCheck}
							title={status === 'open' ? t`暂无待处理举报` : t`暂无举报`}
						/>
					) : (
						<div className="flex flex-col gap-3">
							{queue.items.map((report) => (
								<ReportCard key={report.id} report={report} />
							))}
						</div>
					)}

					<Pager page={queue.page} pageSize={queue.pageSize} total={queue.total} />
				</section>
			)}

			{tab === 'logs' && logs !== null && (
				<section aria-label={t`审核日志`}>
					{logs.items.length === 0 ? (
						<EmptyState icon={History} title={t`暂无审核日志`} />
					) : (
						<Panel as="ul" className="divide-line divide-y">
							{logs.items.map((entry) => (
								<LogRow key={entry.id} entry={entry} />
							))}
						</Panel>
					)}
					<Pager page={logs.page} pageSize={logs.pageSize} total={logs.total} />
				</section>
			)}
		</>
	)
}

type ResolveMode = 'dismiss' | 'resolve' | 'resolve-delete'

function ReportCard({ report }: { report: ModerationReportDto }) {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const [note, setNote] = useState('')
	const [confirmDelete, setConfirmDelete] = useState(false)
	const [submittingMode, setSubmittingMode] = useState<ResolveMode | null>(null)
	const [error, setError] = useState<string | undefined>()
	const isSubmittingThis = submittingMode !== null
	const statusMeta = REPORT_STATUS_META[report.status]
	const resolutionNote = report.resolutionNote ?? ''
	const resolverName = report.resolvedBy?.displayName ?? ''
	const targetHref = resolveReportTargetHref(report)

	/** Settles the report through the plugin, then reloads the page; throws the API's own message. */
	async function submit(mode: ResolveMode) {
		const trimmed = note.trim()
		setSubmittingMode(mode)
		setError(undefined)
		try {
			await postExtJson(
				EXT_ID,
				'resolve',
				{
					reportId: report.id,
					decision: mode === 'dismiss' ? 'dismissed' : 'resolved',
					deleteTarget: mode === 'resolve-delete',
					...(trimmed === '' ? {} : { note: trimmed }),
				},
				{ i18n },
			)
			await revalidator.revalidate()
		} catch (caught) {
			const message =
				caught instanceof Error && caught.message !== '' ? caught.message : t`操作失败，请重试`
			setError(message)
			throw new Error(message, { cause: caught })
		} finally {
			setSubmittingMode(null)
		}
	}

	const submitDecision = (mode: 'dismiss' | 'resolve') => {
		void submit(mode).catch(() => undefined)
	}

	return (
		<Panel as="article" className="flex flex-col gap-3 p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<Tag tone={statusMeta.tone}>{i18n._(statusMeta.label)}</Tag>
					<Tag>{report.targetType === 'thread' ? t`主题举报` : t`帖子举报`}</Tag>
					<MetaList className="flex-wrap gap-y-1 text-meta">
						<MetaItem className="flex items-center gap-1.5">
							<span>
								<Trans>举报人：</Trans>
							</span>
							<StageLink
								to={`/u/${report.reporter.handle}`}
								className="text-ink-strong inline-flex items-center gap-1 font-bold hover:underline"
							>
								<UserAvatar user={report.reporter} size="sm" />
								<span>{report.reporter.displayName}</span>
							</StageLink>
						</MetaItem>
						{report.targetAuthor !== null && (
							<MetaItem className="flex items-center gap-1.5">
								<span>
									<Trans>被举报作者：</Trans>
								</span>
								<StageLink
									to={`/u/${report.targetAuthor.handle}`}
									className="text-ink-strong font-bold hover:underline"
								>
									{report.targetAuthor.displayName}
								</StageLink>
							</MetaItem>
						)}
					</MetaList>
				</div>

				<div className="flex items-center gap-3 text-meta">
					<Timestamp iso={report.createdAt} className="text-ink-faint text-micro" />
					<StageLink
						to={targetHref}
						className="text-accent inline-flex items-center gap-1 hover:underline"
					>
						<span>
							<Trans>查看目标</Trans>
						</span>
						<ArrowUpRight aria-hidden size={13} />
					</StageLink>
				</div>
			</div>

			<div className="border-line bg-control rounded-[2px] border px-3 py-2">
				<p className="text-ink break-words whitespace-pre-wrap">{report.reason}</p>
			</div>

			{report.status !== 'open' && (
				<MetaList className="flex-wrap gap-y-1 text-meta">
					<MetaItem>
						{report.resolvedBy !== null ? (
							report.status === 'dismissed' ? (
								<Trans>
									由{' '}
									<StageLink
										to={`/u/${report.resolvedBy.handle}`}
										className="text-ink-strong font-bold hover:underline"
									>
										{resolverName}
									</StageLink>{' '}
									驳回
								</Trans>
							) : (
								<Trans>
									由{' '}
									<StageLink
										to={`/u/${report.resolvedBy.handle}`}
										className="text-ink-strong font-bold hover:underline"
									>
										{resolverName}
									</StageLink>{' '}
									处理
								</Trans>
							)
						) : report.status === 'dismissed' ? (
							t`由管理人员驳回`
						) : (
							t`由管理人员处理`
						)}
					</MetaItem>
					{report.resolvedAt !== null && (
						<MetaItem tone="tertiary">
							<Timestamp iso={report.resolvedAt} />
						</MetaItem>
					)}
					{report.resolutionNote !== null && (
						<MetaItem className="min-w-0 break-words">{t`备注：${resolutionNote}`}</MetaItem>
					)}
				</MetaList>
			)}

			{report.status === 'open' && (
				<div className="border-line flex flex-col gap-2.5 border-t pt-3">
					<FormError message={error} />
					<div className="flex flex-wrap items-center gap-2">
						<input
							type="text"
							name="note"
							maxLength={500}
							value={note}
							onChange={(event) => setNote(event.currentTarget.value)}
							onKeyDown={(event) => {
								if (event.key === 'Enter') event.preventDefault()
							}}
							placeholder={t`备注（可选）`}
							aria-label={t`处理备注`}
							className="border-line bg-page text-ink-strong placeholder:text-ink-weak/60 hover:border-ink-weak focus:border-accent h-control min-w-0 flex-1 basis-48 rounded-[2px] border px-2.5 text-ui outline-none"
						/>
						<div className="flex flex-wrap items-center gap-2">
							<Button
								tone="ghost"
								type="button"
								isPending={submittingMode === 'dismiss'}
								isDisabled={isSubmittingThis}
								onPress={() => submitDecision('dismiss')}
							>
								<Trans>驳回</Trans>
							</Button>
							<Button
								tone="secondary"
								type="button"
								isPending={submittingMode === 'resolve'}
								isDisabled={isSubmittingThis}
								onPress={() => submitDecision('resolve')}
							>
								<Trans>标记已处理</Trans>
							</Button>
							<Button
								tone="danger"
								type="button"
								isPending={submittingMode === 'resolve-delete'}
								isDisabled={isSubmittingThis}
								onPress={() => setConfirmDelete(true)}
							>
								<Trash2 aria-hidden />
								{report.targetType === 'thread' ? t`处理并删除主题` : t`处理并删除内容`}
							</Button>
						</div>
					</div>
					<ConfirmDialog
						isOpen={confirmDelete}
						onOpenChange={setConfirmDelete}
						title={
							report.targetType === 'thread' ? t`确认处理并删除主题？` : t`确认处理并删除内容？`
						}
						body={t`此操作将删除被举报目标并标记举报为已处理，无法撤销。`}
						confirmLabel={report.targetType === 'thread' ? t`删除主题` : t`删除内容`}
						onConfirm={() => submit('resolve-delete')}
					/>
				</div>
			)}
		</Panel>
	)
}

function LogRow({ entry }: { entry: ModerationLogDto }) {
	const { t, i18n } = useLingui()
	const actionMeta = formatModerationLogAction(i18n, entry.action)
	const targetRef = entry.targetId.slice(0, 8)
	return (
		<li className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
			<div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
				<div className="flex flex-wrap items-center gap-2">
					<Tag tone={actionMeta.tone}>{actionMeta.label}</Tag>
					<StageLink
						to={`/u/${entry.actor.handle}`}
						className="text-ink-strong inline-flex items-center gap-1.5 font-bold hover:underline"
					>
						<UserAvatar user={entry.actor} size="sm" />
						<span>{entry.actor.displayName}</span>
					</StageLink>
					{entry.targetUser !== null ? (
						<span className="text-ink-weak text-meta">
							<Trans>目标用户：</Trans>
							<StageLink
								to={`/u/${entry.targetUser.handle}`}
								className="text-ink-strong font-bold hover:underline"
							>
								{entry.targetUser.displayName}
							</StageLink>
						</span>
					) : entry.targetType === 'thread' ? (
						<StageLink
							to={`/t/${entry.targetId}`}
							className="text-accent text-meta hover:underline"
						>
							{t`主题 #${targetRef}`}
						</StageLink>
					) : (
						<span className="text-ink-weak font-mono text-meta">
							{entry.targetType}:{entry.targetId.slice(0, 8)}
						</span>
					)}
				</div>
				{entry.detail !== null && <p className="text-ink text-meta break-words">{entry.detail}</p>}
			</div>
			<Timestamp iso={entry.createdAt} className="text-ink-weak shrink-0 text-meta" />
		</li>
	)
}

/**
 * `/moderation`: the report queue and the audit log for staff (`moderation.reports`), filtered and
 * paged by the URL (`?tab=logs`, `?status=`, `?page=`). 404 while Pluxum Moderation is stopped.
 */
export const moderationPage = defineWebPluginPage<ModerationPageData>({
	path: '/moderation',
	nav: true,
	async loader({ url, page, api, meta, i18n }) {
		const title = tm(i18n)`审核队列`
		const parsed = parseModerationUrl(url)
		const base = { tab: parsed.tab, status: parsed.status, queue: null, logs: null }
		if (meta.viewer.user === null) return { data: { ...base, access: 'signed-out' }, title }
		if (!meta.viewer.permissions.includes('moderation.reports')) {
			return { data: { ...base, access: 'denied' }, title }
		}
		const query = new URLSearchParams()
		if (parsed.tab === 'queue' && parsed.status !== 'open') query.set('status', parsed.status)
		if (page > 1) query.set('page', String(page))
		const suffix = query.size === 0 ? '' : `?${query}`
		if (parsed.tab === 'logs') {
			const result = await api.call<ModerationLogPageDto>(`/ext/${EXT_ID}/logs${suffix}`)
			if (!result.ok && (result.status === 403 || result.error.code === 'forbidden')) {
				return { data: { ...base, access: 'denied' }, title }
			}
			return { data: { ...base, access: 'staff', logs: api.orThrow(result) }, title }
		}
		const result = await api.call<ModerationQueuePageDto>(`/ext/${EXT_ID}/queue${suffix}`)
		if (!result.ok && (result.status === 403 || result.error.code === 'forbidden')) {
			return { data: { ...base, access: 'denied' }, title }
		}
		return { data: { ...base, access: 'staff', queue: api.orThrow(result) }, title }
	},
	component: ModerationPage,
})

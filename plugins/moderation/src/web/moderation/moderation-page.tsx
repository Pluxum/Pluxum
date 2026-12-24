import type { ModerationQueueStatus, ModerationReportStatus } from '@pluxum/domain'
import { loginHref } from '@pluxum/domain'
import {
	ArrowLeft,
	ArrowUpRight,
	History,
	LogIn,
	RotateCcw,
	ShieldAlert,
	ShieldCheck,
	Trash2,
} from 'lucide-react'
import { useState } from 'react'
import { useRevalidator } from 'react-router'
import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg, t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import {
	defineWebPluginPage,
	SidePanes,
	useMeta,
	UserAvatar,
	type WebPluginPageDetailProps,
	type WebPluginPageProps,
} from '@pluxum/sdk/web'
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
	SegmentCount,
	SegmentNav,
	StageLink,
	Tag,
	Timestamp,
	type TagTone,
	useStageNavigate,
} from '@pluxum/ui'
import type {
	ModerationLogItem,
	ModerationLogsResult,
	ModerationQueueResult,
	ModerationReportItem,
} from '../../index.ts'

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
	'report.reopened': { label: msg`重新打开举报`, tone: 'warning' },
	'user.banned': { label: msg`封禁账号`, tone: 'danger' },
	'user.ban_updated': { label: msg`修改封禁`, tone: 'danger' },
	'user.unbanned': { label: msg`解除封禁`, tone: 'accent' },
	'anonymous.revealed': { label: msg`查看匿名身份`, tone: 'warning' },
}

function isQueueStatus(value: string | null): value is ModerationQueueStatus {
	return value === 'open' || value === 'resolved' || value === 'dismissed' || value === 'all'
}

/** Where the queue stands while the log is open, whose own page `page` is then. */
const QUEUE_PAGE_PARAM = 'qpage'

function pageParam(url: URL, name: string): number {
	const raw = url.searchParams.get(name) ?? ''
	return /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : 1
}

/** Extracts active tab, status filter and page number from a `/moderation` URL. */
export function parseModerationUrl(url: URL): ParsedModerationUrl {
	const rawTab = url.searchParams.get('tab')
	const rawStatus = url.searchParams.get('status')
	return {
		tab: rawTab === 'logs' ? 'logs' : 'queue',
		status: isQueueStatus(rawStatus) ? rawStatus : 'open',
		page: pageParam(url, 'page'),
	}
}

/** Builds a `/moderation?...` filter URL omitting default parameters. */
export function buildModerationHref(
	tab: ModerationTab,
	status: ModerationQueueStatus = 'open',
	page = 1,
): string {
	const params = new URLSearchParams()
	if (tab === 'logs') params.set('tab', 'logs')
	if (status !== 'open') params.set('status', status)
	if (page > 1) params.set(tab === 'logs' ? QUEUE_PAGE_PARAM : 'page', String(page))
	const qs = params.toString()
	return qs === '' ? '/moderation' : `/moderation?${qs}`
}

/** One report beside the queue it was opened from. */
function reportHref(id: string, status: ModerationQueueStatus, page: number): string {
	return buildModerationHref('queue', status, page).replace('/moderation', `/moderation/r/${id}`)
}

/** Builds a safe internal link to the reported post or thread, or null for non-linkable targets (such as private messages). */
export function resolveReportTargetHref(
	report: Pick<ModerationReportItem, 'threadId' | 'postId'>,
): string | null {
	if (report.threadId === null) return null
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
	queue: ModerationQueueResult | null
	logs: ModerationLogsResult | null
}>

/** What the page tells the open report: where to go once it is settled. */
type ReportOutlet = Readonly<{ backHref: string; onSettled: () => Promise<void> }>

function ModerationPage({
	data,
	params,
	renderDetail,
}: WebPluginPageProps<ModerationPageData, ReportOutlet>) {
	const auth = useMeta()?.auth
	const { t } = useLingui()
	const navigate = useStageNavigate()
	const { revalidate } = useRevalidator()
	const { access, status, queue, logs } = data

	if (access !== 'staff' || queue === null) {
		return (
			<SidePanes label={t`审核队列`} aside={null} open>
				<PageHeader title={t`审核队列`} />
				{access === 'signed-out' ? (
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
				) : (
					<EmptyState
						icon={ShieldAlert}
						title={t`没有权限访问审核队列`}
						action={
							<ButtonLink to="/" tone="secondary" size="sm">
								<Trans>返回首页</Trans>
							</ButtonLink>
						}
					/>
				)}
			</SidePanes>
		)
	}

	const { items, page } = queue
	const openId = renderDetail === null ? undefined : params.id
	// Wide screens always have a report open: the first one until another is picked.
	const first = openId === undefined && logs === null ? items[0] : undefined
	const outlet: ReportOutlet = {
		backHref: buildModerationHref('queue', status, page),
		// Settled reports leave the open queue, so the next one takes the place of the one just done.
		onSettled: async () => {
			const at = items.findIndex((item) => item.id === openId)
			if (status !== 'open' || at < 0) {
				await revalidate()
				return
			}
			const next = items[at + 1] ?? items[at - 1]
			await navigate(
				next === undefined
					? buildModerationHref('queue')
					: reportHref(next.id, status, next === items[at + 1] ? page : 1),
				{ replace: true },
			)
		},
	}
	return (
		<SidePanes
			label={t`举报列表`}
			open={openId !== undefined || logs !== null}
			aside={
				<>
					<PageHeader title={t`审核`} />
					<SegmentNav
						column
						label={t`审核视图`}
						name="moderation-view"
						items={[
							{
								to: buildModerationHref('queue', status, page),
								active: logs === null,
								content: (
									<>
										<Trans>举报队列</Trans>
										<SegmentCount count={queue.openCount} />
									</>
								),
							},
							{
								to: buildModerationHref('logs', status, page),
								active: logs !== null,
								content: <Trans>审核日志</Trans>,
							},
						]}
					/>
					<QueueFilter status={status} quiet={logs !== null} />
					{items.length === 0 ? (
						<p className="text-ink-weak py-10 text-center text-ui">
							{status === 'open' ? <Trans>暂无待处理举报</Trans> : <Trans>暂无举报</Trans>}
						</p>
					) : (
						<ul className="max-lg:divide-line-soft -mx-4 max-lg:divide-y lg:-mx-2 lg:space-y-0.5">
							{items.map((report) => (
								<ReportRow
									key={report.id}
									report={report}
									href={reportHref(report.id, status, page)}
									active={report.id === openId}
									standIn={report === first}
									quiet={logs !== null}
									showStatus={status === 'all'}
								/>
							))}
						</ul>
					)}
					<Pager
						page={page}
						pageSize={queue.pageSize}
						total={queue.total}
						paramName={logs === null ? 'page' : QUEUE_PAGE_PARAM}
					/>
				</>
			}
		>
			{logs !== null ? (
				<LogPane logs={logs} backHref={outlet.backHref} />
			) : renderDetail !== null ? (
				renderDetail(outlet)
			) : first !== undefined ? (
				<ReportDetail key={first.id} report={first} outlet={outlet} />
			) : (
				<div className="pt-[20vh]">
					<EmptyState
						icon={ShieldCheck}
						title={status === 'open' ? t`暂无待处理举报` : t`暂无举报`}
					/>
				</div>
			)}
		</SidePanes>
	)
}

/** Which reports the queue lists. Told apart by weight alone, so it stays below the tabs above it. */
function QueueFilter({ status, quiet }: { status: ModerationQueueStatus; quiet: boolean }) {
	const { t, i18n } = useLingui()
	return (
		<nav aria-label={t`举报状态筛选`} className="mb-1 flex gap-4">
			{QUEUE_STATUS_TABS.map((entry) => {
				const active = status === entry.status
				return (
					<StageLink
						key={entry.status}
						to={buildModerationHref('queue', entry.status)}
						aria-current={active ? 'true' : undefined}
						className={`inline-flex h-control-sm items-center text-meta whitespace-nowrap transition-colors ${
							active && !quiet ? 'text-ink-strong font-bold' : 'text-ink-weak hover:text-ink-strong'
						}`}
					>
						{i18n._(entry.label)}
					</StageLink>
				)
			})}
		</nav>
	)
}

const TARGET_LABEL = {
	thread: msg`主题举报`,
	post: msg`帖子举报`,
	message: msg`私信举报`,
} as const

function ReportRow({
	report,
	href,
	active,
	standIn,
	quiet,
	showStatus,
}: {
	report: ModerationReportItem
	href: string
	active: boolean
	/** Shown beside the list without having been picked, which only wide screens do. */
	standIn: boolean
	/** The log is open: the queue steps back, so it does not read as part of the log. */
	quiet: boolean
	showStatus: boolean
}) {
	const { t, i18n } = useLingui()
	const statusMeta = REPORT_STATUS_META[report.status]
	const { title, excerpt } = report.target
	const about = title === null || title === '' ? excerpt : title
	return (
		<li>
			<StageLink
				to={href}
				aria-current={active ? 'page' : undefined}
				className={`group/report block rounded-[2px] px-4 py-2.5 lg:px-2 ${
					active
						? 'bg-selected'
						: `hover:bg-hover active:bg-pressed ${standIn ? 'lg:bg-selected' : ''}`
				}`}
			>
				<span className="flex items-baseline gap-2">
					<span
						className={`min-w-0 flex-1 truncate text-ui ${quiet ? 'text-ink-weak group-hover/report:text-ink-strong' : 'text-ink-strong font-bold'}`}
					>
						{report.reason}
					</span>
					<Timestamp iso={report.createdAt} className="text-ink-weak shrink-0 text-micro" />
				</span>
				<span className="text-ink-weak mt-0.5 line-clamp-1 text-meta break-words">
					{about ?? t`内容已删除或不可见`}
				</span>
				<span className="text-ink-weak mt-1 flex items-center gap-2 text-meta">
					{showStatus && <Tag tone={statusMeta.tone}>{i18n._(statusMeta.label)}</Tag>}
					<span>{i18n._(TARGET_LABEL[report.targetType])}</span>
					<span className="min-w-0 truncate">{report.reporter.displayName}</span>
				</span>
			</StageLink>
		</li>
	)
}

/** Phones show the queue and what is open from it one at a time. */
function BackToQueue({ href }: { href: string }) {
	return (
		<StageLink
			to={href}
			className="text-ink-weak hover:text-ink-strong mb-2 inline-flex items-center gap-1 text-meta lg:hidden"
		>
			<ArrowLeft aria-hidden size={14} />
			<Trans>举报列表</Trans>
		</StageLink>
	)
}

/** The moderation log in the pane beside the queue. */
function LogPane({ logs, backHref }: { logs: ModerationLogsResult; backHref: string }) {
	const { t } = useLingui()
	return (
		<>
			<BackToQueue href={backHref} />
			<PageHeader title={t`审核日志`} />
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
		</>
	)
}

/** One report in the pane beside the queue (the whole screen on a phone). */
function ReportDetail({ report, outlet }: { report: ModerationReportItem; outlet: ReportOutlet }) {
	const { i18n } = useLingui()
	return (
		<div className="mx-auto max-w-[840px]">
			<BackToQueue href={outlet.backHref} />
			<PageHeader title={i18n._(TARGET_LABEL[report.targetType])} />
			<ReportCard key={report.id} report={report} onSettled={outlet.onSettled} />
		</div>
	)
}

function OpenReport({
	data,
	context,
}: WebPluginPageDetailProps<ModerationReportItem | null, ReportOutlet>) {
	if (data === null || context === undefined) return null
	return <ReportDetail report={data} outlet={context} />
}

type ResolveMode = 'dismiss' | 'resolve' | 'resolve-delete' | 'reopen'

function ReportCard({
	report,
	onSettled,
}: {
	report: ModerationReportItem
	onSettled: () => Promise<void>
}) {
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
	const { target } = report
	const { replyCount, otherOpenReports } = target
	const floor = target.floor ?? 0
	const isMessage = report.targetType === 'message'
	const wholeThread = !isMessage && target.opening
	const deleteLabel = wholeThread
		? replyCount > 0
			? t`删除整个主题（含 ${replyCount} 条回复）`
			: t`删除整个主题`
		: t`处理并删除内容`

	/** Settles the report through the plugin, then reloads the page; throws the API's own message. */
	async function submit(mode: ResolveMode) {
		const trimmed = note.trim()
		setSubmittingMode(mode)
		setError(undefined)
		try {
			if (mode === 'reopen') {
				await postExtJson(EXT_ID, 'reopen', { reportId: report.id }, { i18n })
				await revalidator.revalidate()
				return
			} else {
				await postExtJson(
					EXT_ID,
					'resolve',
					{
						reportId: report.id,
						decision: mode === 'dismiss' ? 'dismissed' : 'resolved',
						deleteTarget: mode === 'resolve-delete',
						...(mode === 'resolve-delete' && wholeThread ? { deleteThread: true } : {}),
						...(trimmed === '' ? {} : { note: trimmed }),
					},
					{ i18n },
				)
			}
			await onSettled()
		} catch (caught) {
			const message =
				caught instanceof Error && caught.message !== '' ? caught.message : t`操作失败，请重试`
			setError(message)
			// Another moderator may have got there first: show the queue as it is now.
			void revalidator.revalidate()
			throw new Error(message, { cause: caught })
		} finally {
			setSubmittingMode(null)
		}
	}

	const submitDecision = (mode: 'dismiss' | 'resolve' | 'reopen') => {
		void submit(mode).catch(() => undefined)
	}

	return (
		<Panel as="article" className="flex flex-col gap-3 p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<Tag tone={statusMeta.tone}>{i18n._(statusMeta.label)}</Tag>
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
					{targetHref !== null && (
						<StageLink
							to={targetHref}
							className="text-accent inline-flex items-center gap-1 hover:underline"
						>
							<span>
								<Trans>查看目标</Trans>
							</span>
							<ArrowUpRight aria-hidden size={13} />
						</StageLink>
					)}
				</div>
			</div>

			<div className="flex flex-col gap-1">
				{isMessage ? (
					target.excerpt === null ? (
						<p className="text-ink-weak text-meta">
							<Trans>内容已删除或不可见</Trans>
						</p>
					) : (
						<>
							<p className="text-ink-weak text-meta">
								<Trans>被举报的私信内容</Trans>
							</p>
							<blockquote className="border-line text-ink border-l-2 pl-2.5 text-ui break-words whitespace-pre-wrap">
								{target.excerpt}
							</blockquote>
						</>
					)
				) : target.title === null || target.excerpt === null ? (
					<p className="text-ink-weak text-meta">
						<Trans>内容已删除或不可见</Trans>
					</p>
				) : (
					<>
						<p className="text-ink-weak text-meta break-words">
							<span className="text-ink-strong font-bold">
								{target.title === '' ? t`动态` : target.title}
							</span>{' '}
							{wholeThread ? t`首帖` : t`${floor} 楼`}
						</p>
						<blockquote className="border-line text-ink border-l-2 pl-2.5 text-ui break-words">
							{target.excerpt}
						</blockquote>
					</>
				)}
			</div>

			<div className="border-line bg-control rounded-[2px] border px-3 py-2">
				<p className="text-ink break-words whitespace-pre-wrap">{report.reason}</p>
				{otherOpenReports > 0 && (
					<p className="text-ink-weak mt-1 text-meta">
						{t`同一内容另有 ${otherOpenReports} 条待处理举报`}
					</p>
				)}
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

			{report.status !== 'open' && (
				<div className="border-line flex flex-col items-end gap-2 border-t pt-3">
					<FormError message={error} />
					<Button
						tone="ghost"
						size="sm"
						type="button"
						isPending={submittingMode === 'reopen'}
						isDisabled={isSubmittingThis}
						onPress={() => submitDecision('reopen')}
					>
						<RotateCcw aria-hidden />
						<Trans>重新打开</Trans>
					</Button>
				</div>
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
							{!isMessage && (
								<Button
									tone="danger"
									type="button"
									isPending={submittingMode === 'resolve-delete'}
									isDisabled={isSubmittingThis}
									onPress={() => setConfirmDelete(true)}
								>
									<Trash2 aria-hidden />
									{deleteLabel}
								</Button>
							)}
						</div>
					</div>
					{!isMessage && (
						<ConfirmDialog
							isOpen={confirmDelete}
							onOpenChange={setConfirmDelete}
							title={wholeThread ? t`确认删除整个主题？` : t`确认处理并删除内容？`}
							body={
								wholeThread
									? t`这是主题的首帖，整个主题和 ${replyCount} 条回复会一起删除，无法撤销。`
									: t`此操作将删除被举报目标并标记举报为已处理，无法撤销。`
							}
							confirmLabel={wholeThread ? deleteLabel : t`删除内容`}
							onConfirm={() => submit('resolve-delete')}
						/>
					)}
				</div>
			)}
		</Panel>
	)
}

function LogRow({ entry }: { entry: ModerationLogItem }) {
	const { t, i18n } = useLingui()
	const actionMeta = formatModerationLogAction(i18n, entry.action)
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
					) : entry.targetPath !== null ? (
						<StageLink
							to={entry.targetPath}
							className="text-accent min-w-0 text-meta break-words hover:underline"
						>
							{entry.targetTitle === '' ? t`动态` : entry.targetTitle}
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
 * paged by the URL (`?tab=logs`, `?status=`, `?page=`), with a report open beside the queue at `r/:id`. 404 while Pluxum Moderation is stopped.
 */
export const moderationPage = defineWebPluginPage<
	ModerationPageData,
	ModerationReportItem | null,
	ReportOutlet
>({
	path: '/moderation',
	nav: true,
	aside: true,
	async loader({ url, page, api, meta, i18n }) {
		const title = tm(i18n)`审核队列`
		const parsed = parseModerationUrl(url)
		const base = { tab: parsed.tab, status: parsed.status, queue: null, logs: null }
		if (meta.viewer.user === null) return { data: { ...base, access: 'signed-out' }, title }
		if (!meta.viewer.permissions.includes('moderation.reports')) {
			return { data: { ...base, access: 'denied' }, title }
		}
		// The queue is the page's column whatever is open beside it.
		const list = <T,>(action: string, status: ModerationQueueStatus, at: number) => {
			const query = new URLSearchParams()
			if (status !== 'open') query.set('status', status)
			if (at > 1) query.set('page', String(at))
			return api.call<T>(`/ext/${EXT_ID}/${action}${query.size === 0 ? '' : `?${query}`}`)
		}
		const showsLogs = parsed.tab === 'logs'
		const [queue, logs] = await Promise.all([
			list<ModerationQueueResult>(
				'queue',
				parsed.status,
				showsLogs ? pageParam(url, QUEUE_PAGE_PARAM) : page,
			),
			showsLogs ? list<ModerationLogsResult>('logs', 'open', page) : null,
		])
		for (const result of [queue, logs]) {
			if (result?.ok === false && (result.status === 403 || result.error.code === 'forbidden')) {
				return { data: { ...base, access: 'denied' }, title }
			}
		}
		return {
			data: {
				...base,
				access: 'staff',
				queue: api.orThrow(queue),
				logs: logs === null ? null : api.orThrow(logs),
			},
			title: showsLogs ? tm(i18n)`审核日志` : title,
		}
	},
	component: ModerationPage,
	detail: {
		path: 'r/:id',
		async loader({ params, api, meta }) {
			// The page itself turns away a visitor and a member without access.
			if (!meta.viewer.permissions.includes('moderation.reports')) return { data: null }
			const query = new URLSearchParams({ reportId: params.id ?? '' })
			return {
				data: api.orThrow(await api.call<ModerationReportItem>(`/ext/${EXT_ID}/get?${query}`)),
			}
		},
		component: OpenReport,
	},
})

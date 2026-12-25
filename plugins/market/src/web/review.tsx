import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { isRecord } from '@pluxum/domain'
import { defineWebPluginPage, type WebPluginPageProps } from '@pluxum/sdk/web'
import {
	apiErrorTextOfBody,
	Button,
	ConfirmDialog,
	DialogModal,
	EmptyState,
	FormError,
	NativeSelect,
	Notice,
	Panel,
	SectionLabel,
	StageLink,
	TabIndicator,
	Tag,
	Timestamp,
} from '@pluxum/ui'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import {
	useEffect,
	useId,
	useState,
	type FormEvent,
	type KeyboardEvent,
	type ReactNode,
} from 'react'
import { useRevalidator } from 'react-router'

import type {
	Advisory,
	DecidedVersion,
	HeldVersion,
	LookupPackage,
	RecallPreview,
	ReviewDesk,
} from '../contract.ts'
import {
	ADVISORY_LEVELS,
	EXT_ID,
	REASON_MAX,
	REVIEW_NODE,
	type AdvisoryLevel,
	type VersionStatus,
} from '../shared.ts'
import { CopyButton } from './copy.tsx'
import {
	AdvisoryNotice,
	Capabilities,
	findingText,
	LEVEL_EFFECTS,
	LEVELS,
	localized,
} from './labels.tsx'

export const reviewPage = defineWebPluginPage<ReviewDesk | null>({
	// Inside the admin frame: its route there draws this page, and the frame asks for `admin.access`.
	path: '/admin/market/review',
	nav: true,
	wide: true,
	loader: async ({ api, meta }) => ({
		title: msg`插件审核`,
		data: meta.viewer.permissions.includes(REVIEW_NODE)
			? api.orThrow(await api.call<ReviewDesk>(`/ext/${EXT_ID}/desk`))
			: null,
	}),
	component: ReviewPage,
})

const SAID_MS = 6000

function errorKeyOfBody(body: unknown): string | undefined {
	if (!isRecord(body)) return undefined
	const err = body.error
	return isRecord(err) && typeof err.key === 'string' ? err.key : undefined
}

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- names the answer's type, as `api.call` does.
async function getDeskJson<T>(
	i18n: ReturnType<typeof useLingui>['i18n'],
	action: string,
	params: Record<string, string>,
): Promise<{ ok: true; data: T } | { ok: false; error: string; key?: string }> {
	const query = new URLSearchParams(params).toString()
	let response: Response
	try {
		response = await fetch(`/api/forum/ext/${EXT_ID}/${action}?${query}`, {
			headers: { accept: 'application/json' },
			credentials: 'same-origin',
		})
	} catch {
		return { ok: false, error: i18n._(msg`网络错误，请重试`) }
	}
	const body: unknown = await response.json().catch(() => null)
	if (!response.ok) {
		const key = errorKeyOfBody(body)
		const message =
			apiErrorTextOfBody(i18n, body) ??
			(isRecord(body) && typeof body.message === 'string' ? body.message : null) ??
			i18n._(msg`操作失败，请重试`)
		return { ok: false, error: message, ...(key === undefined ? {} : { key }) }
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- contract validated on server
	return { ok: true, data: body as T }
}

async function postDeskJson(
	i18n: ReturnType<typeof useLingui>['i18n'],
	action: string,
	body: object,
): Promise<{ error: string; key?: string } | null> {
	let response: Response
	try {
		response = await fetch(`/api/forum/ext/${EXT_ID}/${action}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify(body),
		})
	} catch {
		return { error: i18n._(msg`网络错误，请重试`) }
	}
	if (response.ok) return null
	const parsed: unknown = await response.json().catch(() => null)
	const key = errorKeyOfBody(parsed)
	const error =
		apiErrorTextOfBody(i18n, parsed) ??
		(isRecord(parsed) && typeof parsed.message === 'string' ? parsed.message : null) ??
		i18n._(msg`操作失败，请重试`)
	return { error, ...(key === undefined ? {} : { key }) }
}

/** `reportLeftOpen`: the action went through, but the report it answered could not be closed. */
type Done = Readonly<{ reportLeftOpen: boolean }>

/** Runs one action of the desk and reloads it; `busy` and `error` are for the form that asked. */
function useDeskAction() {
	const { i18n } = useLingui()
	const revalidator = useRevalidator()
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string>()
	/** `reportId`: a report this action answers, to be marked as handled along with it. */
	const run = async (action: string, body: object, reportId?: string): Promise<Done | null> => {
		setBusy(true)
		setError(undefined)
		try {
			const failed = await postDeskJson(i18n, action, body)
			if (failed) {
				setError(failed.error)
				if (failed.key === 'market.outdated') {
					await revalidator.revalidate()
				}
				return null
			}
			const left =
				reportId === undefined ? null : await postDeskJson(i18n, 'resolve-report', { id: reportId })
			await revalidator.revalidate()
			// Outdated: somebody else has closed it meanwhile.
			return { reportLeftOpen: left !== null && left.key !== 'market.outdated' }
		} finally {
			setBusy(false)
		}
	}
	/** For `ConfirmDialog`, which closes unless the action throws; it shows `error` itself. */
	const confirm = async (action: string, body: object, reportId?: string): Promise<Done> => {
		const done = await run(action, body, reportId)
		if (!done) throw new Error('')
		return done
	}
	return { busy, error, clearError: () => setError(undefined), run, confirm }
}

const TABS = ['waiting', 'recalls', 'history'] as const
type Tab = (typeof TABS)[number]

const TAB_LABELS: Readonly<Record<Tab, MessageDescriptor>> = {
	waiting: msg`待处理`,
	recalls: msg`召回`,
	history: msg`历史与查询`,
}

/** What the recall dialog opens with; `reportId` when a report asked for it. */
type RecallTarget = Readonly<{ package?: string; versions?: string; reportId?: string }>

function ReviewPage({ data }: WebPluginPageProps<ReviewDesk | null>) {
	const { t } = useLingui()
	const [said, setSaid] = useState<{ text: string }>()
	const say = (text: string) => setSaid({ text })
	const [tab, setTab] = useState<Tab>('waiting')
	const [recalling, setRecalling] = useState<RecallTarget | null>(null)
	const base = useId()
	if (data === null) {
		return <EmptyState icon={ShieldAlert} title={t`没有权限审核插件`} />
	}
	const panel = (id: Tab, children: ReactNode) => (
		// Hidden rather than left out, so a search and what it found survive a change of tab.
		<div
			role="tabpanel"
			id={`${base}-${id}-panel`}
			aria-labelledby={`${base}-${id}-tab`}
			hidden={tab !== id}
		>
			<div className="flex flex-col gap-6">{children}</div>
		</div>
	)
	return (
		<div className="flex flex-col gap-6">
			{data.safetyList === null && <NoSigningKey />}
			<div className="border-line-soft flex flex-wrap items-center justify-between gap-x-6 border-b">
				<DeskTabs
					base={base}
					selected={tab}
					waiting={data.held.length + data.reports.length}
					recalls={data.advisories.length}
					onSelect={setTab}
				/>
				<StageLink to="/market" className="text-ink-weak hover:text-ink-strong text-meta underline">
					<Trans>打开插件市场</Trans>
				</StageLink>
			</div>
			{panel(
				'waiting',
				<>
					{data.failing.length > 0 && <Failing failing={data.failing} />}
					<section>
						<SectionLabel>
							<Trans>待审核</Trans>
						</SectionLabel>
						{data.held.length === 0 ? (
							<EmptyState icon={ShieldCheck} title={t`没有待审核的版本`} />
						) : (
							<div className="flex flex-col gap-3">
								{data.held.map((held) => (
									<HeldCard key={`${held.package}@${held.version}`} held={held} onDone={say} />
								))}
							</div>
						)}
					</section>
					{data.reports.length > 0 && (
						<section>
							<SectionLabel>
								<Trans>举报</Trans>
							</SectionLabel>
							<Panel as="ul" className="divide-line-soft divide-y">
								{data.reports.map((report) => (
									<ReportRow key={report.id} report={report} onDone={say} onRecall={setRecalling} />
								))}
							</Panel>
						</section>
					)}
				</>,
			)}
			{panel(
				'recalls',
				<>
					<div className="flex justify-end">
						<Button type="button" size="sm" onPress={() => setRecalling({})}>
							<Trans>新建召回</Trans>
						</Button>
					</div>
					{data.advisories.length === 0 ? (
						<EmptyState icon={ShieldCheck} title={t`没有生效中的召回`} />
					) : (
						<div className="flex flex-col gap-3">
							{data.advisories.map((advisory) => (
								<Recall key={advisory.id} advisory={advisory} onDone={say} />
							))}
						</div>
					)}
				</>,
			)}
			{panel(
				'history',
				<>
					<section>
						<SectionLabel>
							<Trans>查找插件版本</Trans>
						</SectionLabel>
						<VersionLookup desk={data} onDone={say} onRecall={setRecalling} />
					</section>
					{data.decided.length > 0 && (
						<section>
							<SectionLabel>
								<Trans>最近处理</Trans>
							</SectionLabel>
							<Panel as="ul" className="divide-line-soft divide-y">
								{data.decided.map((entry) => (
									<DecidedRow
										key={`${entry.package}@${entry.version}`}
										entry={entry}
										onDone={say}
									/>
								))}
							</Panel>
						</section>
					)}
					{data.safetyList !== null && <SafetyList list={data.safetyList} />}
				</>,
			)}
			{recalling !== null && (
				<RecallDialog target={recalling} onClose={() => setRecalling(null)} onDone={say} />
			)}
			<Said said={said} />
		</div>
	)
}

function DeskTabs({
	base,
	selected,
	waiting,
	recalls,
	onSelect,
}: {
	base: string
	selected: Tab
	waiting: number
	recalls: number
	onSelect: (tab: Tab) => void
}) {
	const { t, i18n } = useLingui()
	const counts: Readonly<Record<Tab, number>> = { waiting, recalls, history: 0 }
	/** Arrows move along the row, as in any tab list. */
	const move = (event: KeyboardEvent<HTMLButtonElement>) => {
		const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
		if (step === 0) return
		const next = TABS[(TABS.indexOf(selected) + step + TABS.length) % TABS.length]
		if (next === undefined) return
		event.preventDefault()
		onSelect(next)
		document.getElementById(`${base}-${next}-tab`)?.focus()
	}
	return (
		<div role="tablist" aria-label={t`插件审核`} className="flex items-center gap-5">
			{TABS.map((tab) => (
				<button
					key={tab}
					type="button"
					role="tab"
					id={`${base}-${tab}-tab`}
					aria-selected={tab === selected}
					aria-controls={`${base}-${tab}-panel`}
					tabIndex={tab === selected ? 0 : -1}
					onClick={() => onSelect(tab)}
					onKeyDown={move}
					className={`h-control relative -mb-px inline-flex cursor-pointer items-center gap-1.5 text-ui transition-colors ${
						tab === selected ? 'text-ink-strong font-bold' : 'text-ink-weak hover:text-ink-strong'
					}`}
				>
					{i18n._(TAB_LABELS[tab])}
					{counts[tab] > 0 && (
						<Tag tone={tab === 'waiting' ? 'accent' : 'neutral'}>{counts[tab]}</Tag>
					)}
					{tab === selected && <TabIndicator name="market-review-tab" transition={false} />}
				</button>
			))}
		</div>
	)
}

/** What was just done, in view wherever on the desk it was done; it goes away by itself. */
function Said({ said }: { said: { text: string } | undefined }) {
	const [gone, setGone] = useState<object>()
	useEffect(() => {
		if (said === undefined) return undefined
		const timer = setTimeout(() => setGone(said), SAID_MS)
		return () => clearTimeout(timer)
	}, [said])
	return (
		<div role="status" className="pointer-events-none sticky bottom-4 z-20 self-center">
			{said !== undefined && gone !== said && (
				<p className="border-line bg-panel text-ink-strong border px-4 py-2 text-meta shadow-overlay">
					{said.text}
				</p>
			)}
		</div>
	)
}

function Failing({ failing }: { failing: ReviewDesk['failing'] }) {
	return (
		<Notice tone="warning">
			<p className="font-bold">
				<Trans>检查失败（将自动重试）</Trans>
			</p>
			<ul className="text-meta">
				{failing.map((entry) => (
					<li key={entry.package} className="break-words">
						<span className="font-mono">{entry.package}</span>: {entry.error}
					</li>
				))}
			</ul>
		</Notice>
	)
}

function ResolveReportChoice({
	checked,
	onChange,
}: {
	checked: boolean
	onChange: (checked: boolean) => void
}) {
	return (
		<label className="flex cursor-pointer items-center gap-2 text-meta">
			<input
				type="checkbox"
				checked={checked}
				onChange={(event) => onChange(event.currentTarget.checked)}
				className="accent-[var(--c-accent)]"
			/>
			<Trans>同时将该举报标为已处理</Trans>
		</label>
	)
}

/** Asks why before a version is turned down or taken off; the author reads the answer. */
function RejectDialog({
	name,
	version,
	listed,
	reportId,
	onClose,
	onDone,
}: {
	name: string
	version: string
	/** It is on the market now, so this takes it off. */
	listed: boolean
	/** The report that led here. */
	reportId?: string
	onClose: () => void
	onDone: (message: string) => void
}) {
	const { t } = useLingui()
	const { busy, error, run } = useDeskAction()
	const [note, setNote] = useState('')
	const [resolving, setResolving] = useState(true)
	const target = `${name} v${version}`
	const send = async () => {
		const done = await run(
			'decide',
			{ package: name, version, approve: false, note: note.trim() },
			resolving ? reportId : undefined,
		)
		if (!done) return
		onClose()
		if (done.reportLeftOpen) onDone(t`已下架 ${target}，但举报未能标为已处理`)
		else onDone(listed ? t`已下架 ${target}` : t`已拒绝 ${target}`)
	}
	return (
		<DialogModal
			isOpen
			onOpenChange={(open) => {
				if (!open && !busy) onClose()
			}}
			title={listed ? t`下架 ${target}？` : t`拒绝 ${target}？`}
			footer={
				<>
					<Button tone="ghost" isDisabled={busy} onPress={onClose}>
						<Trans>取消</Trans>
					</Button>
					<Button
						tone="danger"
						isPending={busy}
						isDisabled={note.trim() === ''}
						onPress={() => void send()}
					>
						{listed ? <Trans>下架</Trans> : <Trans>拒绝</Trans>}
					</Button>
				</>
			}
		>
			{listed && (
				<p>
					<Trans>已安装的站点不受影响；如需拦截请使用召回。</Trans>
				</p>
			)}
			<label className="flex flex-col gap-1">
				<span className="text-ink-weak text-meta">
					{listed ? <Trans>下架理由（公开可见）</Trans> : <Trans>拒绝理由（公开可见）</Trans>}
				</span>
				<textarea
					value={note}
					onChange={(event) => setNote(event.currentTarget.value)}
					maxLength={REASON_MAX}
					rows={3}
					className={`${INPUT} h-auto w-full py-2`}
				/>
			</label>
			{reportId !== undefined && (
				<ResolveReportChoice checked={resolving} onChange={setResolving} />
			)}
			<FormError message={error} />
		</DialogModal>
	)
}

/** Puts a held or turned down version on the market after all. */
function ApproveDialog({
	name,
	version,
	title,
	onClose,
	onDone,
}: {
	name: string
	version: string
	title: string
	onClose: () => void
	onDone: (message: string) => void
}) {
	const { t } = useLingui()
	const { busy, error, confirm } = useDeskAction()
	const target = `${name} v${version}`
	return (
		<ConfirmDialog
			isOpen
			onOpenChange={(open) => {
				if (!open) onClose()
			}}
			title={title}
			confirmLabel={t`上架`}
			confirmTone="primary"
			isPending={busy}
			error={error}
			onConfirm={async () => {
				await confirm('decide', { package: name, version, approve: true })
				onDone(t`已上架 ${target}`)
			}}
		/>
	)
}

function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
	return (
		<label className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
			<span className="text-ink-weak text-meta">{label}</span>
			{children}
		</label>
	)
}

const INPUT =
	'input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent border outline-none'

/** A dialog form whose body scrolls when it is taller than the screen. */
const scrollingForm =
	(onSubmit: (event: FormEvent<HTMLFormElement>) => void) => (content: ReactNode) => (
		<form onSubmit={onSubmit} className="flex min-h-0 flex-col gap-3">
			{content}
		</form>
	)

function HeldCard({ held, onDone }: { held: HeldVersion; onDone: (message: string) => void }) {
	const { t, i18n } = useLingui()
	const { busy, error, run } = useDeskAction()
	const [rejecting, setRejecting] = useState(false)
	const { version, previous, publisher } = held
	const target = `${held.package} v${version}`
	const approve = async () => {
		if (await run('decide', { package: held.package, version, approve: true })) {
			onDone(t`已上架 ${target}`)
		}
	}
	const filesUrl = `https://www.npmjs.com/package/${held.package}/v/${version}?activeTab=code`
	return (
		<Panel as="article" className="flex flex-col gap-3 p-4">
			<div className="flex flex-wrap items-center gap-2">
				<h3 className="text-ink-strong font-bold">
					{localized(held.title, i18n.locale) || held.id}
				</h3>
				<Tag>{previous === null ? `v${version}` : `v${previous} → v${version}`}</Tag>
				{held.hasBrowserCode && (
					<Tag tone="warning">
						<Trans>含前端代码</Trans>
					</Tag>
				)}
				<span className="text-ink-weak font-mono text-micro break-all">{held.package}</span>
				{held.publishedAt !== null && (
					<Timestamp iso={held.publishedAt} className="text-ink-faint ml-auto text-micro" />
				)}
			</div>
			{held.description !== '' && <p className="break-words">{held.description}</p>}
			<ul
				aria-label={t`需要人工确认的原因`}
				className="border-warning/40 bg-warning-soft text-ink-strong flex list-disc flex-col gap-0.5 rounded-[2px] border py-2 pr-3 pl-7"
			>
				{held.findings.map((finding) => (
					<li key={`${finding.code} ${finding.detail}`} className="break-words">
						{findingText(i18n, finding)}
					</li>
				))}
			</ul>
			<Capabilities declared={held.capabilities} />
			<p className="flex flex-wrap gap-x-4 text-meta">
				<a href={filesUrl} target="_blank" rel="noreferrer" className="underline">
					<Trans>在 npm 上看文件</Trans>
				</a>
				{held.repositoryUrl !== null && (
					<a
						href={held.repositoryUrl}
						target="_blank"
						rel="noreferrer"
						className="break-all underline"
					>
						{held.repositoryUrl}
					</a>
				)}
				{publisher !== null && (
					<span className="text-ink-weak">
						<Trans>npm 发布账号：{publisher}</Trans>
					</span>
				)}
			</p>
			<FormError message={error} />
			<div className="flex flex-wrap items-center justify-end gap-2">
				<Button type="button" tone="ghost" isDisabled={busy} onPress={() => setRejecting(true)}>
					<Trans>拒绝…</Trans>
				</Button>
				<Button type="button" tone="primary" isPending={busy} onPress={() => void approve()}>
					<Trans>通过并上架</Trans>
				</Button>
			</div>
			{rejecting && (
				<RejectDialog
					name={held.package}
					version={version}
					listed={false}
					onClose={() => setRejecting(false)}
					onDone={onDone}
				/>
			)}
		</Panel>
	)
}

function ReportRow({
	report,
	onDone,
	onRecall,
}: {
	report: ReviewDesk['reports'][number]
	onDone: (message: string) => void
	onRecall: (target: RecallTarget) => void
}) {
	const { t } = useLingui()
	const { busy, error, run } = useDeskAction()
	// The version that was on show when the reviewer chose it: taking it off changes `listed`.
	const [delisting, setDelisting] = useState<string | null>(null)
	const { listed } = report
	const resolve = async () => {
		if (await run('resolve-report', { id: report.id })) onDone(t`举报已标为已处理`)
	}
	return (
		<li className="flex flex-col gap-2 px-4 py-3">
			<div className="flex flex-wrap items-center gap-2">
				{listed === null ? (
					<>
						<span className="font-mono">{report.package}</span>
						<Tag>
							<Trans>未在市场显示</Trans>
						</Tag>
					</>
				) : (
					<StageLink
						to={`/market/p/${encodeURIComponent(listed.id)}`}
						className="text-ink-strong font-bold hover:underline"
					>
						{report.package}
					</StageLink>
				)}
				<Timestamp iso={report.createdAt} className="text-ink-faint text-micro" />
			</div>
			<p className="break-words whitespace-pre-wrap">{report.reason}</p>
			<div className="flex flex-wrap items-center justify-end gap-2">
				{listed !== null && (
					<Button type="button" size="sm" tone="ghost" onPress={() => setDelisting(listed.version)}>
						<Trans>下架 v{listed.version}…</Trans>
					</Button>
				)}
				<Button
					type="button"
					size="sm"
					tone="ghost"
					onPress={() => onRecall({ package: report.package, reportId: report.id })}
				>
					<Trans>召回…</Trans>
				</Button>
				<Button type="button" size="sm" isPending={busy} onPress={() => void resolve()}>
					<Trans>标为已处理</Trans>
				</Button>
			</div>
			<FormError message={error} />
			{delisting !== null && (
				<RejectDialog
					name={report.package}
					version={delisting}
					listed
					reportId={report.id}
					onClose={() => setDelisting(null)}
					onDone={onDone}
				/>
			)}
		</li>
	)
}

/** A decision can be turned around here, so a slip is not final. */
function DecidedRow({
	entry,
	onDone,
}: {
	entry: DecidedVersion
	onDone: (message: string) => void
}) {
	const { t, i18n } = useLingui()
	// What was asked for, kept: the status changes while the dialog is still open.
	const [asking, setAsking] = useState<'reject' | 'approve' | null>(null)
	const { version } = entry
	const listed = entry.status === 'listed'
	const target = `${entry.package} v${version}`
	return (
		<li className="flex flex-wrap items-center gap-2 px-4 py-2.5">
			<Tag tone={listed ? 'success' : 'neutral'}>
				{listed ? <Trans>已上架</Trans> : <Trans>已拒绝</Trans>}
			</Tag>
			<span className="text-ink-strong">
				{localized(entry.title, i18n.locale) || entry.id} v{version}
			</span>
			<span className="text-ink-weak font-mono text-micro break-all">{entry.package}</span>
			<Timestamp iso={entry.decidedAt} className="text-ink-faint text-micro" />
			<Button
				type="button"
				size="sm"
				tone="ghost"
				className="ml-auto"
				onPress={() => setAsking(listed ? 'reject' : 'approve')}
			>
				{listed ? <Trans>下架…</Trans> : <Trans>改为上架…</Trans>}
			</Button>
			{entry.note !== null && (
				<p className="text-ink-weak w-full text-meta break-words whitespace-pre-wrap">
					{entry.note}
				</p>
			)}
			{asking === 'reject' && (
				<RejectDialog
					name={entry.package}
					version={version}
					listed
					onClose={() => setAsking(null)}
					onDone={onDone}
				/>
			)}
			{asking === 'approve' && (
				<ApproveDialog
					name={entry.package}
					version={version}
					title={t`改为上架 ${target}？`}
					onClose={() => setAsking(null)}
					onDone={onDone}
				/>
			)}
		</li>
	)
}

const VERSION_STATUS_LABELS: Readonly<
	Record<
		VersionStatus,
		{ label: MessageDescriptor; tone: 'success' | 'warning' | 'danger' | 'neutral' }
	>
> = {
	listed: { label: msg`已上架`, tone: 'success' },
	held: { label: msg`待审核`, tone: 'warning' },
	rejected: { label: msg`已拒绝`, tone: 'neutral' },
	refused: { label: msg`已拦截`, tone: 'danger' },
	gone: { label: msg`已从 npm 移除`, tone: 'neutral' },
}

type ChosenVersion = Readonly<{ package: string; version: string; action: 'reject' | 'approve' }>

/** Any listed package by part of its name or plugin ID, and what can be done with each version. */
function VersionLookup({
	desk,
	onDone,
	onRecall,
}: {
	/** Changes whenever the desk is reloaded, which is when what was found may be out of date. */
	desk: ReviewDesk
	onDone: (message: string) => void
	onRecall: (target: RecallTarget) => void
}) {
	const { t, i18n } = useLingui()
	const [query, setQuery] = useState('')
	const [asked, setAsked] = useState<{ q: string }>()
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string>()
	const [found, setFound] = useState<LookupPackage[] | null>(null)
	const [chosen, setChosen] = useState<ChosenVersion | null>(null)

	useEffect(() => {
		if (asked === undefined) return undefined
		let stale = false
		const load = async () => {
			setBusy(true)
			setError(undefined)
			const res = await getDeskJson<LookupPackage[]>(i18n, 'search-packages', { q: asked.q })
			if (stale) return
			setBusy(false)
			setFound(res.ok ? res.data : null)
			if (!res.ok) setError(res.error)
		}
		void load()
		return () => {
			stale = true
		}
		// oxlint-disable-next-line react/exhaustive-effect-dependencies -- `desk`: a reload searches again
	}, [asked, desk, i18n])

	const chosenTarget = chosen ? `${chosen.package} v${chosen.version}` : ''
	return (
		<Panel className="flex flex-col gap-3 p-4">
			<form
				onSubmit={(event) => {
					event.preventDefault()
					const q = query.trim()
					if (q !== '') setAsked({ q })
				}}
				className="flex flex-wrap items-end gap-2"
			>
				<Field label={<Trans>包名或插件 ID</Trans>}>
					<input
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
						maxLength={214}
						placeholder="pluxum-plugin-..."
						autoComplete="off"
						spellCheck={false}
						className={`${INPUT} font-mono`}
					/>
				</Field>
				<Button type="submit" size="sm" isPending={busy} isDisabled={query.trim() === ''}>
					<Trans>查询</Trans>
				</Button>
			</form>
			<FormError message={error} />
			{found !== null && found.length === 0 && (
				<p role="status" className="text-ink-weak text-meta">
					<Trans>没有匹配的插件</Trans>
				</p>
			)}
			{found?.map((pkg) => (
				<div key={pkg.package} className="flex flex-col gap-2">
					<div className="flex flex-wrap items-center gap-2 text-meta">
						<span className="text-ink-strong font-mono font-bold break-all">{pkg.package}</span>
						<span className="text-ink-weak">{pkg.id}</span>
						<Tag tone={pkg.status === 'active' ? 'success' : 'neutral'}>
							{pkg.status === 'active' ? <Trans>在架中</Trans> : <Trans>已撤回</Trans>}
						</Tag>
					</div>
					{pkg.versions.length === 0 ? (
						<p className="text-ink-weak text-meta">
							<Trans>没有版本记录</Trans>
						</p>
					) : (
						<ul className="divide-line-soft border-line-soft divide-y rounded-[2px] border">
							{pkg.versions.map((ver) => {
								const meta = VERSION_STATUS_LABELS[ver.status]
								const choose = (action: ChosenVersion['action']) =>
									setChosen({ package: pkg.package, version: ver.version, action })
								return (
									<li key={ver.version} className="flex flex-wrap items-center gap-2 px-3 py-2">
										<span className="text-ink-strong font-mono">v{ver.version}</span>
										<Tag tone={meta.tone}>{i18n._(meta.label)}</Tag>
										{ver.reviewed && (
											<Tag tone="neutral">
												<Trans>已审核</Trans>
											</Tag>
										)}
										{ver.publishedAt !== null && (
											<Timestamp iso={ver.publishedAt} className="text-ink-faint text-micro" />
										)}
										<span className="ml-auto flex items-center gap-1">
											{ver.status === 'listed' && (
												<Button
													type="button"
													size="sm"
													tone="ghost"
													onPress={() => choose('reject')}
												>
													<Trans>下架…</Trans>
												</Button>
											)}
											{(ver.status === 'held' || ver.status === 'rejected') && (
												<Button
													type="button"
													size="sm"
													tone="ghost"
													onPress={() => choose('approve')}
												>
													<Trans>上架…</Trans>
												</Button>
											)}
											<Button
												type="button"
												size="sm"
												tone="ghost"
												onPress={() => onRecall({ package: pkg.package, versions: ver.version })}
											>
												<Trans>召回…</Trans>
											</Button>
										</span>
									</li>
								)
							})}
						</ul>
					)}
				</div>
			))}
			{chosen?.action === 'reject' && (
				<RejectDialog
					name={chosen.package}
					version={chosen.version}
					listed
					onClose={() => setChosen(null)}
					onDone={onDone}
				/>
			)}
			{chosen?.action === 'approve' && (
				<ApproveDialog
					name={chosen.package}
					version={chosen.version}
					title={t`上架 ${chosenTarget}？`}
					onClose={() => setChosen(null)}
					onDone={onDone}
				/>
			)}
		</Panel>
	)
}

/** A new recall: the form, then a question that shows which versions it catches. */
function RecallDialog({
	target: opened,
	onClose,
	onDone,
}: {
	target: RecallTarget
	onClose: () => void
	onDone: (message: string) => void
}) {
	const { t, i18n } = useLingui()
	const { busy, error, clearError, confirm } = useDeskAction()
	const [level, setLevel] = useState<AdvisoryLevel>('vulnerable')
	const [reasonZh, setReasonZh] = useState('')
	const [reasonEn, setReasonEn] = useState('')
	const [resolving, setResolving] = useState(true)
	const [previewing, setPreviewing] = useState(false)
	const [previewError, setPreviewError] = useState<string>()
	const [draft, setDraft] = useState<{
		payload: Record<string, unknown>
		package: string
		versions: string
		level: AdvisoryLevel
		matchingVersions: string[]
	} | null>(null)
	const effectId = useId()
	const unexplained = reasonZh.trim() === '' && reasonEn.trim() === ''
	// The first field still to be filled in gets the keyboard.
	const focus = !opened.package ? 'package' : !opened.versions ? 'versions' : 'reason'

	const review = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (previewing || unexplained) return
		const form = new FormData(event.currentTarget)
		const text = (field: string) => {
			const value = form.get(field)
			return (typeof value === 'string' && value.trim()) || undefined
		}
		const pkgName = text('package')
		const range = text('versions')
		if (!pkgName || !range) return

		setPreviewing(true)
		setPreviewError(undefined)
		clearError()
		try {
			const preview = await getDeskJson<RecallPreview>(i18n, 'preview-recall', {
				package: pkgName,
				versions: range,
			})
			if (!preview.ok) {
				setPreviewError(preview.error)
				return
			}
			if (!preview.data.exists) {
				setPreviewError(t`未找到包名 ${pkgName}，请确认该包已登记`)
				return
			}
			setDraft({
				payload: {
					package: pkgName,
					versions: range,
					level,
					reason: { 'zh-CN': text('reasonZh'), en: text('reasonEn') },
					fixedIn: text('fixedIn'),
					replacement: text('replacement'),
					url: text('url'),
				},
				package: pkgName,
				versions: range,
				level,
				matchingVersions: preview.data.matchingVersions,
			})
		} finally {
			setPreviewing(false)
		}
	}
	const target = draft ? `${draft.package} ${draft.versions}` : ''
	const levelLabel = draft ? i18n._(LEVELS[draft.level].label) : ''
	return (
		<DialogModal
			isOpen
			onOpenChange={(open) => {
				if (!open && !busy && !previewing && draft === null) onClose()
			}}
			size="lg"
			title={t`新建召回`}
			wrap={scrollingForm((event) => void review(event))}
			footer={
				<>
					<Button tone="ghost" isDisabled={busy || previewing} onPress={onClose}>
						<Trans>取消</Trans>
					</Button>
					<Button type="submit" tone="danger" isPending={previewing} isDisabled={unexplained}>
						<Trans>召回</Trans>
					</Button>
				</>
			}
		>
			<div className="flex flex-wrap gap-3">
				<Field label={<Trans>npm 包名</Trans>}>
					<input
						name="package"
						required
						autoFocus={focus === 'package'}
						defaultValue={opened.package}
						autoComplete="off"
						spellCheck={false}
						className={`${INPUT} font-mono`}
					/>
				</Field>
				<Field label={<Trans>受影响版本</Trans>}>
					<input
						name="versions"
						required
						autoFocus={focus === 'versions'}
						defaultValue={opened.versions}
						placeholder={t`<1.2.3 或 *`}
						autoComplete="off"
						spellCheck={false}
						className={`${INPUT} font-mono`}
					/>
				</Field>
				<Field label={<Trans>级别</Trans>}>
					<NativeSelect
						name="level"
						value={level}
						aria-describedby={effectId}
						onChange={(event) => {
							const next = ADVISORY_LEVELS.find((entry) => entry === event.currentTarget.value)
							if (next) setLevel(next)
						}}
					>
						{ADVISORY_LEVELS.map((entry) => (
							<option key={entry} value={entry}>
								{i18n._(LEVELS[entry].label)}
							</option>
						))}
					</NativeSelect>
					<span id={effectId} className="text-ink-weak text-micro">
						{i18n._(LEVEL_EFFECTS[level])}
					</span>
				</Field>
				<Field label={<Trans>修复版本（可不填）</Trans>}>
					<input
						name="fixedIn"
						placeholder="1.2.3"
						pattern="\d+\.\d+\.\d+.*"
						title={t`完整的版本号，例如 1.2.3`}
						className={`${INPUT} font-mono`}
					/>
				</Field>
				<Field label={<Trans>原因（中文）</Trans>}>
					<input
						name="reasonZh"
						autoFocus={focus === 'reason'}
						value={reasonZh}
						onChange={(event) => setReasonZh(event.currentTarget.value)}
						maxLength={REASON_MAX}
						className={INPUT}
					/>
				</Field>
				<Field label={<Trans>原因（英文）</Trans>}>
					<input
						name="reasonEn"
						value={reasonEn}
						onChange={(event) => setReasonEn(event.currentTarget.value)}
						maxLength={REASON_MAX}
						className={INPUT}
					/>
				</Field>
				<p className="text-ink-weak -mt-2 w-full text-micro">
					<Trans>中英文原因至少填一项。</Trans>
				</p>
				<Field label={<Trans>替代插件的包名（可不填）</Trans>}>
					<input
						name="replacement"
						autoComplete="off"
						spellCheck={false}
						className={`${INPUT} font-mono`}
					/>
				</Field>
				<Field label={<Trans>详情链接（可不填）</Trans>}>
					<input
						name="url"
						type="url"
						pattern="https://.*"
						title={t`以 https:// 开头的地址`}
						placeholder="https://"
						className={INPUT}
					/>
				</Field>
			</div>
			{opened.reportId !== undefined && (
				<ResolveReportChoice checked={resolving} onChange={setResolving} />
			)}
			<FormError message={previewError} />
			<ConfirmDialog
				isOpen={draft !== null}
				onOpenChange={(open) => {
					if (!open) {
						setDraft(null)
						clearError()
					}
				}}
				title={t`召回 ${target}？`}
				body={
					draft && (
						<div className="flex flex-col gap-1 text-meta">
							<p className="text-ink-strong font-bold">
								<Trans>级别：{levelLabel}</Trans>
							</p>
							{draft.matchingVersions.length > 0 ? (
								<p className="break-words">
									<Trans>命中版本：{draft.matchingVersions.map((v) => `v${v}`).join('、')}</Trans>
								</p>
							) : (
								<p className="text-ink-weak">
									<Trans>当前没有已收录的版本命中此范围。</Trans>
								</p>
							)}
						</div>
					)
				}
				confirmLabel={t`召回`}
				isPending={busy}
				error={error}
				onConfirm={async () => {
					if (draft === null) return
					const done = await confirm(
						'recall',
						draft.payload,
						resolving ? opened.reportId : undefined,
					)
					onClose()
					onDone(
						done.reportLeftOpen ? t`已召回 ${target}，但举报未能标为已处理` : t`已召回 ${target}`,
					)
				}}
			/>
		</DialogModal>
	)
}

/** Left empty, a field is cleared. */
const orNull = (value: string) => value.trim() || null

function EditRecallDialog({
	advisory,
	onClose,
	onDone,
}: {
	advisory: Advisory
	onClose: () => void
	onDone: (text: string) => void
}) {
	const { t } = useLingui()
	const { busy, error, run } = useDeskAction()
	const [reasonZh, setReasonZh] = useState(advisory.reason['zh-CN'] ?? '')
	const [reasonEn, setReasonEn] = useState(advisory.reason.en ?? '')
	const [fixedIn, setFixedIn] = useState(advisory.fixedIn ?? '')
	const [replacement, setReplacement] = useState(advisory.replacement ?? '')
	const [url, setUrl] = useState(advisory.url ?? '')
	const unexplained = reasonZh.trim() === '' && reasonEn.trim() === ''

	const save = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (unexplained) return
		const reason: Record<string, string> = {}
		if (reasonZh.trim() !== '') reason['zh-CN'] = reasonZh.trim()
		if (reasonEn.trim() !== '') reason.en = reasonEn.trim()
		const ok = await run('update-recall', {
			id: advisory.id,
			reason,
			fixedIn: orNull(fixedIn),
			replacement: orNull(replacement),
			url: orNull(url),
		})
		if (ok) {
			onClose()
			onDone(t`已更新召回 ${advisory.id}`)
		}
	}

	return (
		<DialogModal
			isOpen
			onOpenChange={(open) => {
				if (!open && !busy) onClose()
			}}
			title={t`编辑召回 ${advisory.id}`}
			wrap={scrollingForm((event) => void save(event))}
			footer={
				<>
					<Button tone="ghost" isDisabled={busy} onPress={onClose}>
						<Trans>取消</Trans>
					</Button>
					<Button type="submit" tone="primary" isPending={busy} isDisabled={unexplained}>
						<Trans>保存</Trans>
					</Button>
				</>
			}
		>
			<label className="flex flex-col gap-1">
				<span className="text-ink-weak text-meta">
					<Trans>原因（中文）</Trans>
				</span>
				<input
					value={reasonZh}
					onChange={(event) => setReasonZh(event.currentTarget.value)}
					maxLength={REASON_MAX}
					className={INPUT}
				/>
			</label>
			<label className="flex flex-col gap-1">
				<span className="text-ink-weak text-meta">
					<Trans>原因（英文）</Trans>
				</span>
				<input
					value={reasonEn}
					onChange={(event) => setReasonEn(event.currentTarget.value)}
					maxLength={REASON_MAX}
					className={INPUT}
				/>
			</label>
			<label className="flex flex-col gap-1">
				<span className="text-ink-weak text-meta">
					<Trans>修复版本（留空可清除）</Trans>
				</span>
				<input
					value={fixedIn}
					onChange={(event) => setFixedIn(event.currentTarget.value)}
					placeholder="1.2.3"
					pattern="(\d+\.\d+\.\d+.*)?"
					title={t`完整的版本号，例如 1.2.3`}
					className={`${INPUT} font-mono`}
				/>
			</label>
			<label className="flex flex-col gap-1">
				<span className="text-ink-weak text-meta">
					<Trans>替代插件的包名（留空可清除）</Trans>
				</span>
				<input
					name="replacement"
					value={replacement}
					onChange={(event) => setReplacement(event.currentTarget.value)}
					autoComplete="off"
					spellCheck={false}
					className={`${INPUT} font-mono`}
				/>
			</label>
			<label className="flex flex-col gap-1">
				<span className="text-ink-weak text-meta">
					<Trans>详情链接（留空可清除）</Trans>
				</span>
				<input
					name="url"
					type="url"
					value={url}
					onChange={(event) => setUrl(event.currentTarget.value)}
					pattern="https://.*"
					title={t`以 https:// 开头的地址`}
					placeholder="https://"
					className={INPUT}
				/>
			</label>
			<FormError message={error} />
		</DialogModal>
	)
}

function Recall({ advisory, onDone }: { advisory: Advisory; onDone: (text: string) => void }) {
	const { t } = useLingui()
	const { busy, error, clearError, confirm } = useDeskAction()
	const [asking, setAsking] = useState(false)
	const [editing, setEditing] = useState(false)
	const { id } = advisory
	return (
		<div>
			<div className="mb-1 flex flex-wrap items-center gap-2 text-meta">
				<span className="font-mono">{advisory.package}</span>
				<span className="text-ink-weak">{id}</span>
				<Timestamp iso={advisory.publishedAt} className="text-ink-faint text-micro" />
				<Button
					type="button"
					size="sm"
					tone="ghost"
					className="ml-auto"
					onPress={() => setEditing(true)}
				>
					<Trans>编辑</Trans>
				</Button>
				<Button
					type="button"
					size="sm"
					tone="ghost"
					onPress={() => {
						clearError()
						setAsking(true)
					}}
				>
					<Trans>撤销召回</Trans>
				</Button>
			</div>
			<AdvisoryNotice advisory={advisory} />
			{editing && (
				<EditRecallDialog advisory={advisory} onClose={() => setEditing(false)} onDone={onDone} />
			)}
			<ConfirmDialog
				isOpen={asking}
				onOpenChange={setAsking}
				title={t`撤销召回 ${id}？`}
				body={t`因它自动停用的插件会在各站点下次检查时恢复运行。`}
				confirmLabel={t`撤销召回`}
				isPending={busy}
				error={error}
				onConfirm={async () => {
					await confirm('withdraw-recall', { id })
					onDone(t`已撤销召回 ${id}`)
				}}
			/>
		</div>
	)
}

function NoSigningKey() {
	return (
		<Notice tone="danger">
			<Trans>未配置签名密钥，无法发布召回，请检查服务器日志。</Trans>
		</Notice>
	)
}

/** Rarely needed: how other sites follow the list this one signs. */
function SafetyList({ list }: { list: NonNullable<ReviewDesk['safetyList']> }) {
	const settings = `PLUXUM_SAFETY_LIST_URL=${list.url}\nPLUXUM_SAFETY_LIST_KEYS=${list.key}`
	return (
		<details className="bg-panel rounded-[2px] px-4 py-3 text-meta">
			<summary className="text-ink-strong cursor-pointer font-bold">
				<Trans>安全清单配置</Trans>
			</summary>
			<div className="mt-3 flex flex-col gap-2">
				<p>
					<Trans>
						第 {list.sequence} 号，签发于 <Timestamp iso={list.issuedAt} />
					</Trans>
				</p>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<span className="text-ink-weak">
						<Trans>环境变量配置</Trans>
					</span>
					<CopyButton text={settings}>
						<Trans>复制配置</Trans>
					</CopyButton>
				</div>
				<code className="font-mono break-all whitespace-pre-wrap select-all">{settings}</code>
			</div>
		</details>
	)
}

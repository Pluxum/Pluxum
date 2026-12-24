import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { isRecord } from '@pluxum/domain'
import { defineWebPluginPage, type WebPluginPageProps } from '@pluxum/sdk/web'
import {
	apiErrorTextOfBody,
	Button,
	ButtonLink,
	ConfirmDialog,
	DialogModal,
	EmptyState,
	FormError,
	NativeSelect,
	Notice,
	Panel,
	SectionLabel,
	scrollIntoViewSmart,
	StageLink,
	Tag,
	Timestamp,
} from '@pluxum/ui'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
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

/** Runs one action of the desk and reloads it; `busy` and `error` are for the form that asked. */
function useDeskAction() {
	const { i18n } = useLingui()
	const revalidator = useRevalidator()
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string>()
	const run = async (action: string, body: object): Promise<boolean> => {
		setBusy(true)
		setError(undefined)
		try {
			let response: Response
			try {
				response = await fetch(`/api/forum/ext/${EXT_ID}/${action}`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					credentials: 'same-origin',
					body: JSON.stringify(body),
				})
			} catch {
				setError(i18n._(msg`网络错误，请重试`))
				return false
			}
			const parsed: unknown =
				response.status === 204 ? null : await response.json().catch(() => null)
			if (!response.ok) {
				const key = errorKeyOfBody(parsed)
				const message =
					apiErrorTextOfBody(i18n, parsed) ??
					(isRecord(parsed) && typeof parsed.message === 'string' ? parsed.message : null) ??
					i18n._(msg`操作失败，请重试`)
				setError(message)
				if (key === 'market.outdated') {
					await revalidator.revalidate()
				}
				return false
			}
			await revalidator.revalidate()
			return true
		} finally {
			setBusy(false)
		}
	}
	/** For `ConfirmDialog`, which closes unless the action throws; it shows `error` itself. */
	const confirm = async (action: string, body: object): Promise<void> => {
		if (!(await run(action, body))) throw new Error('')
	}
	return { busy, error, clearError: () => setError(undefined), run, confirm }
}

function ReviewPage({ data }: WebPluginPageProps<ReviewDesk | null>) {
	const { t } = useLingui()
	const [said, setSaid] = useState<{ text: string }>()
	const say = (text: string) => setSaid({ text })
	const [recalling, setRecalling] = useState({ round: 0, name: '' })
	const recallRef = useRef<HTMLDivElement>(null)
	if (data === null) {
		return <EmptyState icon={ShieldAlert} title={t`没有权限审核插件`} />
	}
	const recall = (name: string) => {
		setRecalling(({ round }) => ({ round: round + 1, name }))
		if (recallRef.current) scrollIntoViewSmart(recallRef.current, { block: 'start' })
	}
	return (
		<div className="flex flex-col gap-6">
			<ButtonLink to="/market" size="sm" className="self-start">
				<Trans>打开插件市场</Trans>
			</ButtonLink>
			{data.safetyList === null && <NoSigningKey />}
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
							<ReportRow key={report.id} report={report} onDone={say} onRecall={recall} />
						))}
					</Panel>
				</section>
			)}
			{data.failing.length > 0 && (
				<Notice tone="warning">
					<p className="font-bold">
						<Trans>这些包最近一次检查没有完成，会自动重试</Trans>
					</p>
					<ul className="text-meta">
						{data.failing.map((entry) => (
							<li key={entry.package} className="break-words">
								<span className="font-mono">{entry.package}</span>: {entry.error}
							</li>
						))}
					</ul>
				</Notice>
			)}
			{data.decided.length > 0 && (
				<section>
					<SectionLabel>
						<Trans>最近处理</Trans>
					</SectionLabel>
					<Panel as="ul" className="divide-line-soft divide-y">
						{data.decided.map((entry) => (
							<DecidedRow key={`${entry.package}@${entry.version}`} entry={entry} onDone={say} />
						))}
					</Panel>
				</section>
			)}
			<section>
				<SectionLabel>
					<Trans>按包名查找版本</Trans>
				</SectionLabel>
				<LookupPackagePanel onDone={say} />
			</section>
			<section>
				<SectionLabel>
					<Trans>召回</Trans>
				</SectionLabel>
				<div ref={recallRef} className="flex scroll-mt-20 flex-col gap-3">
					<RecallForm key={recalling.round} name={recalling.name} onDone={say} />
					{data.advisories.map((advisory) => (
						<Recall key={advisory.id} advisory={advisory} onDone={say} />
					))}
				</div>
			</section>
			{data.safetyList !== null && <SafetyList list={data.safetyList} />}
			<Said said={said} />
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

/** Asks why before a version is turned down or taken off; the author reads the answer. */
function RejectDialog({
	name,
	version,
	listed,
	onClose,
	onDone,
}: {
	name: string
	version: string
	/** It is on the market now, so this takes it off. */
	listed: boolean
	onClose: () => void
	onDone: (message: string) => void
}) {
	const { t } = useLingui()
	const { busy, error, run } = useDeskAction()
	const [note, setNote] = useState('')
	const target = `${name} v${version}`
	const send = async () => {
		if (await run('decide', { package: name, version, approve: false, note: note.trim() })) {
			onClose()
			onDone(listed ? t`已下架 ${target}` : t`已拒绝 ${target}`)
		}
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
					<Trans>
						更早的已上架版本会继续显示。已经装上它的站点不受影响，需要通知它们时请用召回。
					</Trans>
				</p>
			)}
			<label className="flex flex-col gap-1">
				<span className="text-ink-weak text-meta">
					<Trans>理由（作者重新运行 workflow 时能看到）</Trans>
				</span>
				<textarea
					value={note}
					onChange={(event) => setNote(event.currentTarget.value)}
					maxLength={REASON_MAX}
					rows={3}
					className={`${INPUT} h-auto w-full py-2`}
				/>
			</label>
			<FormError message={error} />
		</DialogModal>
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
				{held.hasBrowserCode && (
					<span className="text-ink-weak">
						<Trans>含在访客浏览器里运行的代码</Trans>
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
	onRecall: (name: string) => void
}) {
	const { t } = useLingui()
	const { busy, error, run } = useDeskAction()
	const [delisting, setDelisting] = useState(false)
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
					<Button type="button" size="sm" tone="ghost" onPress={() => setDelisting(true)}>
						<Trans>下架 v{listed.version}…</Trans>
					</Button>
				)}
				<Button type="button" size="sm" tone="ghost" onPress={() => onRecall(report.package)}>
					<Trans>召回…</Trans>
				</Button>
				<Button type="button" size="sm" isPending={busy} onPress={() => void resolve()}>
					<Trans>标为已处理</Trans>
				</Button>
			</div>
			<FormError message={error} />
			{delisting && listed !== null && (
				<RejectDialog
					name={report.package}
					version={listed.version}
					listed
					onClose={() => setDelisting(false)}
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
	const { busy, error, confirm } = useDeskAction()
	const [asking, setAsking] = useState(false)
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
				onPress={() => setAsking(true)}
			>
				{listed ? <Trans>下架…</Trans> : <Trans>改为上架…</Trans>}
			</Button>
			{entry.note !== null && (
				<p className="text-ink-weak w-full text-meta break-words whitespace-pre-wrap">
					{entry.note}
				</p>
			)}
			{asking &&
				(listed ? (
					<RejectDialog
						name={entry.package}
						version={version}
						listed
						onClose={() => setAsking(false)}
						onDone={onDone}
					/>
				) : (
					<ConfirmDialog
						isOpen
						onOpenChange={setAsking}
						title={t`改为上架 ${target}？`}
						confirmLabel={t`上架`}
						confirmTone="primary"
						isPending={busy}
						error={error}
						onConfirm={async () => {
							await confirm('decide', { package: entry.package, version, approve: true })
							onDone(t`已上架 ${target}`)
						}}
					/>
				))}
		</li>
	)
}

const VERSION_STATUS_LABELS: Readonly<
	Record<
		VersionStatus,
		{ label: ReturnType<typeof msg>; tone: 'success' | 'warning' | 'danger' | 'neutral' }
	>
> = {
	listed: { label: msg`已上架`, tone: 'success' },
	held: { label: msg`待审核`, tone: 'warning' },
	rejected: { label: msg`已拒绝`, tone: 'neutral' },
	refused: { label: msg`已拦截`, tone: 'danger' },
	gone: { label: msg`已从 npm 移除`, tone: 'neutral' },
}

function LookupPackagePanel({ onDone }: { onDone: (message: string) => void }) {
	const { i18n } = useLingui()
	const [query, setQuery] = useState('')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string>()
	const [found, setFound] = useState<LookupPackage | null>(null)
	const [delistingVersion, setDelistingVersion] = useState<string | null>(null)

	const search = async (name: string) => {
		const trimmed = name.trim()
		if (trimmed === '') return
		setBusy(true)
		setError(undefined)
		try {
			const res = await getDeskJson<LookupPackage>(i18n, 'package-versions', { package: trimmed })
			if (!res.ok) {
				setFound(null)
				setError(res.error)
				return
			}
			setFound(res.data)
		} finally {
			setBusy(false)
		}
	}

	return (
		<Panel className="flex flex-col gap-3 p-4">
			<form
				onSubmit={(event) => {
					event.preventDefault()
					void search(query)
				}}
				className="flex flex-wrap items-end gap-2"
			>
				<Field label={<Trans>npm 包名</Trans>}>
					<input
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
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
			{found !== null && (
				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap items-center gap-2 text-meta">
						<span className="text-ink-strong font-mono font-bold">{found.package}</span>
						<span className="text-ink-weak">{found.id}</span>
						<Tag tone={found.status === 'active' ? 'success' : 'neutral'}>
							{found.status === 'active' ? <Trans>在架中</Trans> : <Trans>已撤回</Trans>}
						</Tag>
					</div>
					{found.versions.length === 0 ? (
						<p className="text-ink-weak text-meta">
							<Trans>没有版本记录</Trans>
						</p>
					) : (
						<ul className="divide-line-soft border-line-soft divide-y rounded-[2px] border">
							{found.versions.map((ver) => {
								const meta = VERSION_STATUS_LABELS[ver.status]
								return (
									<li key={ver.version} className="flex flex-wrap items-center gap-2 px-3 py-2">
										<span className="text-ink-strong font-mono">v{ver.version}</span>
										<Tag tone={meta.tone}>{i18n._(meta.label)}</Tag>
										{ver.reviewed && (
											<Tag tone="neutral">
												<Trans>已人工审核</Trans>
											</Tag>
										)}
										{ver.publishedAt !== null && (
											<Timestamp iso={ver.publishedAt} className="text-ink-faint text-micro" />
										)}
										{ver.status === 'listed' && (
											<Button
												type="button"
												size="sm"
												tone="ghost"
												className="ml-auto"
												onPress={() => setDelistingVersion(ver.version)}
											>
												<Trans>下架…</Trans>
											</Button>
										)}
									</li>
								)
							})}
						</ul>
					)}
					{delistingVersion !== null && (
						<RejectDialog
							name={found.package}
							version={delistingVersion}
							listed
							onClose={() => setDelistingVersion(null)}
							onDone={(message) => {
								onDone(message)
								void search(found.package)
							}}
						/>
					)}
				</div>
			)}
		</Panel>
	)
}

/** `name`: the package a reviewer chose to recall elsewhere on the page; the form opens with it. */
function RecallForm({ name, onDone }: { name: string; onDone: (message: string) => void }) {
	const { t, i18n } = useLingui()
	const { busy, error, clearError, confirm } = useDeskAction()
	const [level, setLevel] = useState<AdvisoryLevel>('vulnerable')
	const [previewing, setPreviewing] = useState(false)
	const [previewError, setPreviewError] = useState<string>()
	const [draft, setDraft] = useState<{
		payload: Record<string, unknown>
		package: string
		versions: string
		level: AdvisoryLevel
		matchingVersions: string[]
	} | null>(null)
	const [round, setRound] = useState(0)

	const review = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (previewing) return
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
		<details open={name !== ''} className="border-line-soft rounded-[2px] border px-4 py-3">
			<summary className="text-ink-strong cursor-pointer font-bold">
				<Trans>召回一个插件</Trans>
			</summary>
			<form key={round} onSubmit={(e) => void review(e)} className="mt-3 flex flex-wrap gap-3">
				<Field label={<Trans>npm 包名</Trans>}>
					<input
						name="package"
						required
						defaultValue={name}
						autoComplete="off"
						spellCheck={false}
						className={`${INPUT} font-mono`}
					/>
				</Field>
				<Field label={<Trans>受影响的版本（如 &lt;1.2.3；* 表示全部）</Trans>}>
					<input
						name="versions"
						required
						// Opened from a report: the package is filled in, the versions come next.
						autoFocus={name !== ''}
						placeholder="<1.2.3"
						autoComplete="off"
						spellCheck={false}
						className={`${INPUT} font-mono`}
					/>
				</Field>
				<Field label={<Trans>级别</Trans>}>
					<NativeSelect
						name="level"
						value={level}
						aria-describedby="recall-effect"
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
					<span id="recall-effect" className="text-ink-weak text-micro">
						{i18n._(LEVEL_EFFECTS[level])}
					</span>
				</Field>
				<Field label={<Trans>原因（中文）</Trans>}>
					<input name="reasonZh" required maxLength={REASON_MAX} className={INPUT} />
				</Field>
				<Field label={<Trans>原因（英文，可不填）</Trans>}>
					<input name="reasonEn" maxLength={REASON_MAX} className={INPUT} />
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
				<Field label={<Trans>替代插件的包名（可不填）</Trans>}>
					<input name="replacement" className={`${INPUT} font-mono`} />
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
				<div className="w-full">
					<FormError message={previewError} />
				</div>
				<div className="flex w-full justify-end">
					<Button type="submit" tone="danger" isPending={previewing}>
						<Trans>召回</Trans>
					</Button>
				</div>
			</form>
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
						<div className="flex flex-col gap-2 text-meta">
							<p>
								<strong>
									<Trans>级别：{levelLabel}</Trans>
								</strong>
							</p>
							<p>
								{i18n._(LEVEL_EFFECTS[draft.level])} <Trans>最迟约 6 小时内生效。</Trans>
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
					await confirm('recall', draft.payload)
					setLevel('vulnerable')
					setRound((value) => value + 1)
					onDone(t`已召回 ${target}`)
				}}
			/>
		</details>
	)
}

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

	const save = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		const trimmedZh = reasonZh.trim()
		const trimmedEn = reasonEn.trim()
		if (trimmedZh === '' && trimmedEn === '') return
		const reason: Record<string, string> = {}
		if (trimmedZh !== '') reason['zh-CN'] = trimmedZh
		if (trimmedEn !== '') reason.en = trimmedEn
		const trimmedFixed = fixedIn.trim()
		const ok = await run('update-recall', {
			id: advisory.id,
			reason,
			fixedIn: trimmedFixed === '' ? null : trimmedFixed,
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
			onSubmit={(e) => void save(e)}
			footer={
				<>
					<Button tone="ghost" isDisabled={busy} onPress={onClose}>
						<Trans>取消</Trans>
					</Button>
					<Button
						type="submit"
						tone="primary"
						isPending={busy}
						isDisabled={reasonZh.trim() === '' && reasonEn.trim() === ''}
					>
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
					<Trans>原因（英文，可不填）</Trans>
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
			<Trans>没有可用的签名密钥，召回发不出去。请查看服务器日志。</Trans>
		</Notice>
	)
}

function SafetyList({ list }: { list: NonNullable<ReviewDesk['safetyList']> }) {
	const settings = `PLUXUM_SAFETY_LIST_URL=${list.url}\nPLUXUM_SAFETY_LIST_KEYS=${list.key}`
	return (
		<section>
			<SectionLabel>
				<Trans>安全清单</Trans>
			</SectionLabel>
			<Panel className="flex flex-col gap-2 px-4 py-3 text-meta">
				<p>
					<Trans>
						第 {list.sequence} 号，签发于 <Timestamp iso={list.issuedAt} />
					</Trans>
				</p>
				<div className="flex flex-wrap items-center gap-3">
					<Trans>其他站点这样使用它：</Trans>
					<CopyButton text={settings}>
						<Trans>复制两行设置</Trans>
					</CopyButton>
				</div>
				<code className="font-mono break-all whitespace-pre-wrap select-all">{settings}</code>
			</Panel>
		</section>
	)
}

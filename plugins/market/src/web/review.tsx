import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { defineWebPluginPage, type WebPluginPageProps } from '@pluxum/sdk/web'
import {
	Button,
	ConfirmDialog,
	EmptyState,
	FormError,
	NativeSelect,
	Notice,
	Panel,
	postExtJson,
	SectionLabel,
	StageLink,
	Tag,
	Timestamp,
} from '@pluxum/ui'
import { ArrowRight, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { useRevalidator } from 'react-router'

import type { Advisory, HeldVersion, ReviewDesk } from '../contract.ts'
import { ADVISORY_LEVELS, EXT_ID, REASON_MAX, REVIEW_NODE } from '../shared.ts'
import { AdvisoryNotice, Capabilities, findingText, LEVELS, localized } from './labels.tsx'

export const reviewPage = defineWebPluginPage<ReviewDesk | null>({
	// Inside the admin frame: its route there draws this page, and the frame asks for `admin.access`.
	path: '/admin/market',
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
			await postExtJson(EXT_ID, action, body, { i18n })
			await revalidator.revalidate()
			return true
		} catch (caught) {
			setError(caught instanceof Error ? caught.message : String(caught))
			return false
		} finally {
			setBusy(false)
		}
	}
	return { busy, error, run }
}

function ReviewPage({ data }: WebPluginPageProps<ReviewDesk | null>) {
	const { t } = useLingui()
	if (data === null) {
		return <EmptyState icon={ShieldAlert} title={t`没有权限审核插件`} />
	}
	return (
		<>
			<StageLink
				to="/market"
				className="text-ink-weak hover:text-ink-strong mb-4 inline-flex items-center gap-1.5"
			>
				<Trans>打开插件市场</Trans>
				<ArrowRight aria-hidden size={14} />
			</StageLink>
			<div className="flex flex-col gap-6">
				<section>
					<SectionLabel>
						<Trans>待审核</Trans>
					</SectionLabel>
					{data.held.length === 0 ? (
						<EmptyState icon={ShieldCheck} title={t`没有待审核的版本`} />
					) : (
						<div className="flex flex-col gap-3">
							{data.held.map((held) => (
								<HeldCard key={`${held.package}@${held.version}`} held={held} />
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
								<ReportRow key={report.id} report={report} />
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
				<section>
					<SectionLabel>
						<Trans>召回</Trans>
					</SectionLabel>
					<div className="flex flex-col gap-3">
						<RecallForm />
						{data.advisories.map((advisory) => (
							<Recall key={advisory.id} advisory={advisory} />
						))}
					</div>
				</section>
				<SafetyList list={data.safetyList} />
			</div>
		</>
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

function HeldCard({ held }: { held: HeldVersion }) {
	const { t, i18n } = useLingui()
	const { busy, error, run } = useDeskAction()
	const [note, setNote] = useState('')
	const { version, previous, publisher } = held
	const decide = (approve: boolean) =>
		void run('decide', { package: held.package, version, approve, note: note.trim() })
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
			<ul className="flex list-disc flex-col gap-0.5 pl-5">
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
			<div className="flex flex-wrap items-center gap-2">
				<input
					value={note}
					onChange={(event) => setNote(event.currentTarget.value)}
					maxLength={REASON_MAX}
					aria-label={t`审核备注`}
					placeholder={t`备注（可选）`}
					className={`${INPUT} min-w-0 flex-1 basis-full sm:basis-48`}
				/>
				<Button type="button" tone="ghost" isDisabled={busy} onPress={() => decide(false)}>
					<Trans>拒绝</Trans>
				</Button>
				<Button type="button" tone="primary" isDisabled={busy} onPress={() => decide(true)}>
					<Trans>通过并上架</Trans>
				</Button>
			</div>
		</Panel>
	)
}

function ReportRow({ report }: { report: ReviewDesk['reports'][number] }) {
	const { busy, error, run } = useDeskAction()
	return (
		<li className="flex flex-col gap-1 px-4 py-3">
			<div className="flex flex-wrap items-center gap-2">
				{report.pluginId === null ? (
					<span className="font-mono">{report.package}</span>
				) : (
					<StageLink
						to={`/market/p/${encodeURIComponent(report.pluginId)}`}
						className="text-ink-strong font-bold hover:underline"
					>
						{report.package}
					</StageLink>
				)}
				<Timestamp iso={report.createdAt} className="text-ink-faint text-micro" />
				<Button
					type="button"
					size="sm"
					tone="ghost"
					className="ml-auto"
					isDisabled={busy}
					onPress={() => void run('resolve-report', { id: report.id })}
				>
					<Trans>标为已处理</Trans>
				</Button>
			</div>
			<p className="break-words whitespace-pre-wrap">{report.reason}</p>
			<FormError message={error} />
		</li>
	)
}

function RecallForm() {
	const { t, i18n } = useLingui()
	const { busy, error, run } = useDeskAction()
	const [draft, setDraft] = useState<Record<string, unknown> | null>(null)
	const [round, setRound] = useState(0)

	const review = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		const form = new FormData(event.currentTarget)
		const text = (name: string) => {
			const value = form.get(name)
			return (typeof value === 'string' && value.trim()) || undefined
		}
		setDraft({
			package: text('package'),
			versions: text('versions'),
			level: text('level'),
			reason: { 'zh-CN': text('reasonZh'), en: text('reasonEn') },
			fixedIn: text('fixedIn'),
			replacement: text('replacement'),
			url: text('url'),
		})
	}
	const target = `${String(draft?.package)} ${String(draft?.versions)}`
	return (
		<details className="border-line-soft rounded-[2px] border px-4 py-3">
			<summary className="text-ink-strong cursor-pointer font-bold">
				<Trans>召回一个插件</Trans>
			</summary>
			<form key={round} onSubmit={review} className="mt-3 flex flex-wrap gap-3">
				<Field label={<Trans>npm 包名</Trans>}>
					<input name="package" required className={`${INPUT} font-mono`} />
				</Field>
				<Field label={<Trans>受影响的版本（semver 范围）</Trans>}>
					<input name="versions" required placeholder="<1.2.3" className={`${INPUT} font-mono`} />
				</Field>
				<Field label={<Trans>级别</Trans>}>
					<NativeSelect name="level" defaultValue="vulnerable">
						{ADVISORY_LEVELS.map((level) => (
							<option key={level} value={level}>
								{i18n._(LEVELS[level].label)}
							</option>
						))}
					</NativeSelect>
				</Field>
				<Field label={<Trans>原因（中文）</Trans>}>
					<input name="reasonZh" required maxLength={REASON_MAX} className={INPUT} />
				</Field>
				<Field label={<Trans>原因（英文，可不填）</Trans>}>
					<input name="reasonEn" maxLength={REASON_MAX} className={INPUT} />
				</Field>
				<Field label={<Trans>修复版本（可不填）</Trans>}>
					<input name="fixedIn" placeholder="1.2.3" className={`${INPUT} font-mono`} />
				</Field>
				<Field label={<Trans>替代插件的包名（可不填）</Trans>}>
					<input name="replacement" className={`${INPUT} font-mono`} />
				</Field>
				<Field label={<Trans>详情链接（可不填）</Trans>}>
					<input name="url" type="url" placeholder="https://" className={INPUT} />
				</Field>
				<div className="flex w-full justify-end">
					<Button type="submit" tone="danger">
						<Trans>召回</Trans>
					</Button>
				</div>
			</form>
			<ConfirmDialog
				isOpen={draft !== null}
				onOpenChange={(open) => {
					if (!open) setDraft(null)
				}}
				title={t`召回 ${target}？`}
				body={
					draft?.level === 'malicious'
						? t`所有使用安全清单的站点都会禁止安装它，并自动停用已经装上的，最迟约 6 小时内生效。`
						: t`所有使用安全清单的站点都会收到这条召回，最迟约 6 小时内生效。`
				}
				confirmLabel={t`召回`}
				isPending={busy}
				error={error}
				onConfirm={async () => {
					if (draft === null || !(await run('recall', draft))) return
					setDraft(null)
					setRound((value) => value + 1)
				}}
			/>
		</details>
	)
}

function Recall({ advisory }: { advisory: Advisory }) {
	const { t } = useLingui()
	const { busy, error, run } = useDeskAction()
	const [asking, setAsking] = useState(false)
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
					onPress={() => setAsking(true)}
				>
					<Trans>撤销召回</Trans>
				</Button>
			</div>
			<AdvisoryNotice advisory={advisory} />
			<ConfirmDialog
				isOpen={asking}
				onOpenChange={setAsking}
				title={t`撤销召回 ${id}？`}
				body={t`因它自动停用的插件会在各站点下次检查时恢复运行。`}
				confirmLabel={t`撤销召回`}
				isPending={busy}
				error={error}
				onConfirm={async () => {
					if (await run('withdraw-recall', { id })) setAsking(false)
				}}
			/>
		</div>
	)
}

function SafetyList({ list }: { list: ReviewDesk['safetyList'] }) {
	return (
		<section>
			<SectionLabel>
				<Trans>安全清单</Trans>
			</SectionLabel>
			{list === null ? (
				<Notice tone="danger">
					<Trans>没有可用的签名密钥，召回发不出去。请查看服务器日志。</Trans>
				</Notice>
			) : (
				<Panel className="flex flex-col gap-1 px-4 py-3 text-meta">
					<p>
						<Trans>
							第 {list.sequence} 号，签发于 <Timestamp iso={list.issuedAt} />
						</Trans>
					</p>
					<p>
						<Trans>其他站点这样使用它：</Trans>
					</p>
					<code className="font-mono break-all select-all">PLUXUM_SAFETY_LIST_URL={list.url}</code>
					<code className="font-mono break-all select-all">PLUXUM_SAFETY_LIST_KEYS={list.key}</code>
				</Panel>
			)}
		</section>
	)
}

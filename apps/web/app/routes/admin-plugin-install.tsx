import { Trans, useLingui } from '@lingui/react/macro'
import { ArrowLeft, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { data } from 'react-router'
import {
	Button,
	Notice,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
	useStageNavigate,
	useUiTimeZone,
	formatDateTime,
} from '@pluxum/ui'

import type { Route } from './+types/admin-plugin-install'
import { MarketBrowser } from '../components/admin/market-browser'
import { PageConflicts } from '../components/admin/page-conflicts'
import { Advisories } from '../components/admin/plugin-safety'
import { AdminSudoButton, AdminSudoPanel, useAdminSudo } from '../components/admin/sudo-panel'
import { StageLink } from '../components/stage/stage'
import {
	fetchAdminRuntimeJson,
	mutateAdminRuntimeJson,
	type AdminSudoStatus,
} from '../lib/admin-p4'
import { reviewPageConflicts } from '../lib/page-conflicts.server'
import {
	describeInstallFailure,
	formatBytes,
	localizedTitle,
	markDestructiveLines,
	type InstallFailure,
	type PageConflict,
	type PluginInstallOutcome,
	type PluginOriginChange,
	type PluginReview,
	type PluginReviewCapabilities,
	type PluginReviewMigration,
} from '../lib/plugin-install'
import { pluxumServerContext } from '../server-context'

const PAGE = '/admin/plugins/install'

/** After these the host has thrown the review away, so confirming it again cannot work. */
const FINAL_FAILURES = new Set([
	'INVALID_REVIEW',
	'STAGED_FILES_CHANGED',
	'MIGRATION_FAILED',
	'ACTIVATION_FAILED',
])

export async function loader({ request, context }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const reviewId = url.searchParams.get('review') ?? ''
	const [sudoResult, reviewResult] = await Promise.all([
		fetchAdminRuntimeJson<AdminSudoStatus>(request, '/admin/sudo'),
		reviewId === ''
			? null
			: fetchAdminRuntimeJson<PluginReview>(
					request,
					`/admin/plugin-reviews/${encodeURIComponent(reviewId)}`,
				),
	])
	if (reviewResult !== null && !reviewResult.ok) {
		if (!reviewResult.available) throw data(null, { status: 404 })
		if (reviewResult.code !== 'INVALID_REVIEW') {
			throw data(reviewResult.message, { status: reviewResult.status })
		}
	}
	const review = reviewResult?.ok ? reviewResult.value : null
	return {
		sudo: sudoResult.ok ? sudoResult.value : { active: false, remainingMs: 0 },
		sudoCallback: url.searchParams.get('sudo'),
		packageName: url.searchParams.get('name') ?? '',
		review,
		pageConflicts:
			review === null
				? []
				: await reviewPageConflicts(
						context.get(pluxumServerContext),
						review.id,
						review.capabilities?.pages ?? [],
					),
		reviewExpired: reviewResult !== null && !reviewResult.ok,
		marketUrl: process.env.PLUXUM_MARKET_URL?.trim() || null,
	}
}

export default function AdminPluginInstallRoute({ loaderData }: Route.ComponentProps) {
	const { sudo, sudoCallback, packageName, review, pageConflicts, reviewExpired, marketUrl } =
		loaderData
	return (
		<AdminPluginInstallView
			key={review?.reviewId ?? ''}
			sudo={sudo}
			sudoCallback={sudoCallback}
			packageName={packageName}
			review={review}
			pageConflicts={pageConflicts}
			reviewExpired={reviewExpired}
			marketUrl={marketUrl}
		/>
	)
}

export function AdminPluginInstallView({
	sudo,
	sudoCallback,
	packageName,
	review,
	pageConflicts,
	reviewExpired,
	marketUrl = null,
}: {
	sudo: AdminSudoStatus
	sudoCallback: string | null
	packageName: string
	review: PluginReview | null
	pageConflicts: readonly PageConflict[]
	reviewExpired: boolean
	/** Origin of the plugin market this forum uses, if any. */
	marketUrl?: string | null
}) {
	const adminSudo = useAdminSudo(sudo, sudoCallback)
	return (
		<div className="flex flex-col gap-4">
			<StageLink
				to="/admin/plugins"
				className="text-ink-weak hover:text-ink-strong inline-flex items-center gap-1.5 self-start text-meta"
			>
				<ArrowLeft aria-hidden size={14} />
				<Trans>返回插件列表</Trans>
			</StageLink>
			{reviewExpired && (
				<Notice tone="warning">
					<Trans>这次审阅已过期，请重新获取。</Trans>
				</Notice>
			)}
			{review === null ? (
				<FetchForm packageName={packageName} marketUrl={marketUrl} />
			) : (
				<>
					<AdminSudoPanel sudo={adminSudo} />
					<ReviewDetails review={review} pageConflicts={pageConflicts} />
					<ConfirmPanel
						review={review}
						unlocked={sudo.active}
						unlockButton={<AdminSudoButton sudo={adminSudo} />}
					/>
				</>
			)}
		</div>
	)
}

function FetchForm({ packageName, marketUrl }: { packageName: string; marketUrl: string | null }) {
	const { t, i18n } = useLingui()
	const navigate = useStageNavigate()
	const [name, setName] = useState(packageName)
	const [version, setVersion] = useState('')
	const [pending, setPending] = useState(false)
	const [failure, setFailure] = useState<InstallFailure | null>(null)

	const submit = async (wanted: string, wantedVersion: string) => {
		if (pending || wanted === '') return
		setPending(true)
		setFailure(null)
		const result = await mutateAdminRuntimeJson<PluginReview>('/admin/plugin-reviews', {
			method: 'POST',
			body: JSON.stringify({ name: wanted, version: wantedVersion || undefined }),
		})
		setPending(false)
		if (!result.ok) {
			setFailure(result)
			return
		}
		await navigate(`${PAGE}?review=${encodeURIComponent(result.data.reviewId)}`)
	}

	return (
		<>
			<Panel className="border-line-soft flex flex-col gap-3 border px-5 py-4">
				<div>
					<h2 className="text-ink-strong text-heading font-bold">
						<Trans>从 npm 安装插件</Trans>
					</h2>
					<p className="text-ink-weak mt-1 text-meta">
						<Trans>先下载并检查，不会运行任何代码。确认审阅内容后才会安装。</Trans>
					</p>
				</div>
				<form
					className="flex flex-wrap items-end gap-2"
					onSubmit={(event) => {
						event.preventDefault()
						void submit(name.trim(), version.trim())
					}}
				>
					<label className="flex min-w-0 flex-[2] basis-64 flex-col gap-1">
						<span className="text-ink-weak text-meta">
							<Trans>npm 包名</Trans>
						</span>
						<input
							name="name"
							value={name}
							onChange={(event) => setName(event.currentTarget.value)}
							placeholder="@scope/pluxum-plugin-example"
							autoComplete="off"
							spellCheck={false}
							className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent border font-mono outline-none"
						/>
					</label>
					<label className="flex min-w-0 flex-1 basis-32 flex-col gap-1">
						<span className="text-ink-weak text-meta">
							<Trans>版本（可不填）</Trans>
						</span>
						<input
							name="version"
							value={version}
							onChange={(event) => setVersion(event.currentTarget.value)}
							placeholder="latest"
							autoComplete="off"
							spellCheck={false}
							className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent border font-mono outline-none"
						/>
					</label>
					<Button type="submit" tone="primary" isPending={pending} isDisabled={name.trim() === ''}>
						{t`下载并审阅`}
					</Button>
				</form>
				{failure && (
					<Notice tone="danger" animate>
						<span className="break-words">{describeInstallFailure(failure, i18n)}</span>
					</Notice>
				)}
			</Panel>
			{marketUrl !== null && (
				<MarketBrowser
					marketUrl={marketUrl}
					busy={pending}
					onPick={(picked) => {
						setName(picked)
						setVersion('')
						void submit(picked, '')
					}}
				/>
			)}
		</>
	)
}

function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
	return (
		<div className="min-w-0">
			<dt className="text-ink-faint text-micro">{label}</dt>
			<dd className="text-ink-strong text-meta break-words">{children}</dd>
		</div>
	)
}

function ReviewDetails({
	review,
	pageConflicts,
}: {
	review: PluginReview
	pageConflicts: readonly PageConflict[]
}) {
	const { i18n } = useLingui()
	const timeZone = useUiTimeZone()
	const dependencies = Object.entries(review.dependencies)
	const pending = review.migrations.filter((migration) => !migration.applied).length
	return (
		<>
			<Panel className="border-line-soft flex flex-col gap-4 border px-5 py-4">
				<div className="flex flex-wrap items-center gap-2">
					<h2 className="text-ink-strong text-heading font-bold">
						{localizedTitle(review.title, i18n.locale) ?? review.id}
					</h2>
					<span className="text-ink-faint font-mono text-meta">{review.id}</span>
					<Tag tone="accent">
						{review.installedVersion === null
							? `v${review.version}`
							: `v${review.installedVersion} → v${review.version}`}
					</Tag>
					{review.marketReviewed && (
						<Tag tone="success">
							<Trans>市场已审核</Trans>
						</Tag>
					)}
				</div>
				<dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
					<Fact label={<Trans>npm 包</Trans>}>
						<a
							href={`https://www.npmjs.com/package/${review.packageName}/v/${review.version}`}
							target="_blank"
							rel="noreferrer"
							className="hover:text-accent font-mono underline"
						>
							{review.packageName}
						</a>
					</Fact>
					<Fact label={<Trans>发布者</Trans>}>{review.publisher ?? '—'}</Fact>
					<Fact label={<Trans>发布时间</Trans>}>
						{review.publishedAt === null ? '—' : <Timestamp iso={review.publishedAt} />}
					</Fact>
					<Fact label={<Trans>体积</Trans>}>
						<Trans>
							{formatBytes(review.totalBytes, i18n.locale)}，{review.fileCount} 个文件
						</Trans>
					</Fact>
					<Fact label={<Trans>提供服务</Trans>}>{review.provides ?? '—'}</Fact>
					<Fact label={<Trans>必需服务</Trans>}>{review.inject.join(', ') || '—'}</Fact>
					<Fact label={<Trans>可选服务</Trans>}>{review.optional.join(', ') || '—'}</Fact>
					<Fact label={<Trans>审阅有效至</Trans>}>
						{formatDateTime(review.expiresAt, i18n.locale, timeZone)}
					</Fact>
				</dl>
				{review.deprecated && (
					<Notice tone="warning">
						<Trans>作者已弃用这个版本：{review.deprecated}</Trans>
					</Notice>
				)}
				<Advisories advisories={review.advisories} />
				<OriginChanges changes={review.originChanges} />
				<Provenance review={review} />
			</Panel>

			<Panel className="border-line-soft flex flex-col gap-3 border px-5 py-4">
				<SectionLabel>
					<Trans>能力声明</Trans>
				</SectionLabel>
				<p className="text-ink-weak text-meta">
					<Trans>
						由插件作者填写，仅供参考。插件与站点在同一进程运行，能访问站点能访问的一切，请只安装信任的插件。
					</Trans>
				</p>
				<Capabilities capabilities={review.capabilities} />
				<PageConflicts conflicts={pageConflicts} />
				{review.hasBrowserCode && (
					<Notice tone="info">
						<Trans>包含前端代码，安装后会在每位访客的浏览器里运行。</Trans>
					</Notice>
				)}
				{dependencies.length > 0 && (
					<Notice tone="info">
						<Trans>
							插件声明了 npm 依赖，但不会自动安装；如果作者没有把它们打包进来，插件会启动失败：
						</Trans>{' '}
						<span className="font-mono text-meta">
							{dependencies.map(([name, range]) => `${name}@${range}`).join(', ')}
						</span>
					</Notice>
				)}
			</Panel>

			<Panel className="border-line-soft flex flex-col gap-3 border px-5 py-4">
				<SectionLabel>
					<Trans>数据库改动</Trans>
				</SectionLabel>
				{review.migrations.length === 0 ? (
					<p className="text-ink-weak text-meta">
						<Trans>不改动数据库。</Trans>
					</p>
				) : (
					<>
						<p className="text-ink-weak text-meta">
							<Trans>
								将执行 {pending} 个迁移文件。迁移执行后不能撤销，之后切换回旧版本也只会切换代码。
							</Trans>
						</p>
						{review.migrations.map((migration) => (
							<MigrationSql key={migration.filename} migration={migration} />
						))}
					</>
				)}
			</Panel>
		</>
	)
}

function Provenance({ review }: { review: PluginReview }) {
	const { provenance } = review
	if (!provenance?.verified) {
		return (
			<Notice tone="warning" icon={ShieldAlert}>
				<p className="font-bold">
					<Trans>没有来源证明</Trans>
				</p>
				<p className="text-meta">
					<Trans>无法确认这个包由哪个代码仓库构建，也无法排除发布账号被盗用。</Trans>
				</p>
			</Notice>
		)
	}
	return (
		<Notice tone="success" icon={ShieldCheck}>
			<p className="font-bold">
				<Trans>来源证明有效</Trans>
			</p>
			<p className="text-meta break-all">
				{provenance.subject ?? '—'}
				{provenance.transparencyLogUrl && (
					<>
						{' · '}
						<a
							href={provenance.transparencyLogUrl}
							target="_blank"
							rel="noreferrer"
							className="underline"
						>
							<Trans>公开日志</Trans>
						</a>
					</>
				)}
			</p>
		</Notice>
	)
}

function OriginChangeText({ change }: { change: PluginOriginChange }) {
	const { kind, previous, current } = change
	if (kind === 'publisher-changed') {
		const next = current ?? '—'
		return (
			<Trans>
				npm 发布账号从 {previous} 变成了 {next}
			</Trans>
		)
	}
	if (kind === 'provenance-lost') {
		return <Trans>已安装的版本能证明由 {previous} 构建，这个版本没有来源证明</Trans>
	}
	return previous === current ? (
		<Trans>仓库地址还是 {previous}，但已经不是原来那个仓库或主人</Trans>
	) : (
		<Trans>
			构建它的仓库从 {previous} 变成了 {current}
		</Trans>
	)
}

function OriginChanges({ changes }: { changes: readonly PluginOriginChange[] }) {
	if (changes.length === 0) return null
	return (
		<Notice tone="danger" icon={ShieldAlert}>
			<p className="font-bold">
				<Trans>来源和已安装的版本不同</Trans>
			</p>
			<ul className="mt-1 list-disc pl-4 text-meta">
				{changes.map((change) => (
					<li key={change.kind} className="break-words">
						<OriginChangeText change={change} />
					</li>
				))}
			</ul>
			<p className="mt-1 text-meta">
				<Trans>作者可能换了发布方式，也可能账号或仓库被他人控制。先向作者核实。</Trans>
			</p>
		</Notice>
	)
}

function Capabilities({ capabilities }: { capabilities: PluginReviewCapabilities | null }) {
	const { t } = useLingui()
	const declared = capabilities ?? {}
	const rows: ReadonlyArray<readonly [label: string, value: boolean | readonly string[]]> = [
		[t`数据库`, declared.database ?? false],
		[t`密钥`, declared.secrets ?? false],
		[t`文件存储`, declared.storage ?? false],
		[t`联网地址`, declared.network ?? []],
		[t`页面`, declared.pages ?? []],
		[t`界面插槽`, declared.slots ?? []],
		[t`权限`, declared.permissions ?? []],
		[t`事件`, declared.hooks ?? []],
	]
	const shown = rows.filter(([, value]) => (typeof value === 'boolean' ? value : value.length > 0))
	if (shown.length === 0) {
		return (
			<p className="text-ink-weak text-meta">
				<Trans>没有声明任何能力。</Trans>
			</p>
		)
	}
	return (
		<dl className="divide-line-soft border-line-soft divide-y rounded-[2px] border">
			{shown.map(([label, value]) => (
				<div key={label} className="flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 text-meta">
					<dt className="text-ink-weak w-24 shrink-0">{label}</dt>
					<dd className="text-ink-strong min-w-0 flex-1 break-words">
						{typeof value === 'boolean' ? (
							<Trans>使用</Trans>
						) : (
							<span className="font-mono">{value.join(', ')}</span>
						)}
					</dd>
				</div>
			))}
		</dl>
	)
}

function MigrationSql({ migration }: { migration: PluginReviewMigration }) {
	const destructive = migration.destructiveFindings.length > 0
	return (
		<details
			open={!migration.applied}
			className={`rounded-[2px] border ${destructive ? 'border-danger/40' : 'border-line-soft'}`}
		>
			<summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2">
				<span className="text-ink-strong font-mono text-meta">{migration.filename}</span>
				{migration.applied && (
					<Tag tone="neutral">
						<Trans>已执行过，不再执行</Trans>
					</Tag>
				)}
				{destructive && (
					<Tag tone="danger">
						<Trans>可能丢失数据</Trans>
					</Tag>
				)}
			</summary>
			<pre className="border-line-soft max-h-96 overflow-auto border-t py-2 font-mono text-meta">
				{markDestructiveLines(migration).map((line) => (
					<div
						key={line.number}
						data-destructive={line.destructive || undefined}
						className={
							line.destructive
								? 'bg-danger-soft px-3 font-bold text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]'
								: 'text-ink px-3'
						}
					>
						{line.text || ' '}
					</div>
				))}
			</pre>
		</details>
	)
}

function Consent({
	checked,
	onChange,
	children,
}: {
	checked: boolean
	onChange: (checked: boolean) => void
	children: ReactNode
}) {
	return (
		<label className="text-ink-strong flex cursor-pointer items-start gap-2 text-ui">
			<input
				type="checkbox"
				checked={checked}
				onChange={(event) => onChange(event.currentTarget.checked)}
				className="mt-1 size-3.5 shrink-0 accent-[var(--c-accent)]"
			/>
			<span>{children}</span>
		</label>
	)
}

function ConfirmPanel({
	review,
	unlocked,
	unlockButton,
}: {
	review: PluginReview
	unlocked: boolean
	unlockButton: ReactNode
}) {
	const { i18n } = useLingui()
	const navigate = useStageNavigate()
	const [overrideCooldown, setOverrideCooldown] = useState(false)
	const [acknowledgeSql, setAcknowledgeSql] = useState(false)
	const [acknowledgeOrigin, setAcknowledgeOrigin] = useState(false)
	const originChanged = review.originChanges.length > 0
	const recalled = review.advisories.some(
		({ level }) => level === 'blocked' || level === 'malicious',
	)
	const [pending, setPending] = useState<'install' | 'discard' | null>(null)
	const [failure, setFailure] = useState<InstallFailure | null>(null)
	const over = failure?.code !== undefined && FINAL_FAILURES.has(failure.code)
	const consented =
		(!review.cooldownBlocked || overrideCooldown) &&
		(!review.hasDestructiveSql || acknowledgeSql) &&
		(!originChanged || acknowledgeOrigin)
	const cooldownHours = Math.round(review.cooldownMs / 3_600_000)
	const reviewPath = `/admin/plugin-reviews/${encodeURIComponent(review.reviewId)}`

	const confirm = async () => {
		setPending('install')
		setFailure(null)
		const result = await mutateAdminRuntimeJson<PluginInstallOutcome>(`${reviewPath}/confirm`, {
			method: 'POST',
			body: JSON.stringify({
				reviewDigest: review.reviewDigest,
				overrideCooldown,
				acknowledgeDestructiveSql: acknowledgeSql,
				acknowledgeOriginChange: acknowledgeOrigin,
			}),
		})
		setPending(null)
		if (!result.ok) {
			setFailure(result)
			return
		}
		await navigate(`/admin/plugins?plugin=${encodeURIComponent(result.data.pluginId)}`)
	}

	const discard = async () => {
		setPending('discard')
		// An expired review is gone already, so there is nothing to report.
		await mutateAdminRuntimeJson(reviewPath, { method: 'DELETE' })
		setPending(null)
		await navigate(`${PAGE}?name=${encodeURIComponent(review.packageName)}`, { replace: true })
	}

	return (
		<Panel className="border-line-soft flex flex-col gap-3 border px-5 py-4">
			{review.cooldownBlocked && (
				<Consent checked={overrideCooldown} onChange={setOverrideCooldown}>
					<Trans>
						这个版本发布不足 {cooldownHours} 小时，出问题的版本往往在这段时间内被发现。仍要安装。
					</Trans>
				</Consent>
			)}
			{originChanged && (
				<Consent checked={acknowledgeOrigin} onChange={setAcknowledgeOrigin}>
					<Trans>我已核实来源为什么变了，仍要升级。</Trans>
				</Consent>
			)}
			{review.hasDestructiveSql && (
				<Consent checked={acknowledgeSql} onChange={setAcknowledgeSql}>
					<Trans>我已看过标红的 SQL，了解它们可能删除数据。</Trans>
				</Consent>
			)}
			{failure && (
				<Notice tone="danger" animate>
					<span className="break-words">{describeInstallFailure(failure, i18n)}</span>
				</Notice>
			)}
			<div className="flex flex-wrap items-center justify-end gap-2">
				{!unlocked && (
					<span className="text-ink-weak mr-auto flex items-center gap-2 text-meta">
						<Trans>安装前需验证身份</Trans>
						{unlockButton}
					</span>
				)}
				<Button
					type="button"
					tone="ghost"
					isPending={pending === 'discard'}
					isDisabled={pending === 'install'}
					onPress={() => void discard()}
				>
					{over ? <Trans>重新获取</Trans> : <Trans>放弃</Trans>}
				</Button>
				<Button
					type="button"
					tone="primary"
					isPending={pending === 'install'}
					isDisabled={!unlocked || !consented || recalled || over || pending === 'discard'}
					onPress={() => void confirm()}
				>
					{review.installedVersion === null ? (
						<Trans>安装 v{review.version}</Trans>
					) : (
						<Trans>升级到 v{review.version}</Trans>
					)}
				</Button>
			</div>
		</Panel>
	)
}

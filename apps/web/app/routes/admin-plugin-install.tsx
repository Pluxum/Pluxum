import { Trans, useLingui } from '@lingui/react/macro'
import { ArrowLeft, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { data } from 'react-router'
import {
	Button,
	ButtonLink,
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
import { PageConflicts } from '../components/admin/page-conflicts'
import { Capabilities, Fact } from '../components/admin/plugin-facts'
import { Advisories } from '../components/admin/plugin-safety'
import {
	FROM_MARKET_PARAM,
	INSTALL_PAGE,
	marketPluginPage,
	usePluginReview,
} from '../components/admin/use-plugin-review'
import { AdminSudoPanel, useAdminSudo } from '../components/admin/sudo-panel'
import { StageLink } from '../components/stage/stage'
import {
	fetchAdminRuntimeJson,
	mutateAdminRuntimeJson,
	type AdminSudoStatus,
} from '../lib/admin-p4'
import { marketEdition } from '../lib/market.server'
import { reviewPageConflicts } from '../lib/page-conflicts.server'
import { keepNoticeAcrossReload } from '../lib/reload-notice'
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
	type PluginReviewMigration,
} from '../lib/plugin-install'
import { pluxumServerContext } from '../server-context'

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
		version: url.searchParams.get('version') ?? '',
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
		hasMarket: marketEdition() === 'client',
		marketId: url.searchParams.get(FROM_MARKET_PARAM),
	}
}

export default function AdminPluginInstallRoute({ loaderData }: Route.ComponentProps) {
	const { review, ...rest } = loaderData
	return <AdminPluginInstallView key={review?.reviewId ?? ''} review={review} {...rest} />
}

export function AdminPluginInstallView({
	sudo,
	sudoCallback,
	packageName,
	version = '',
	review,
	pageConflicts,
	reviewExpired,
	hasMarket = false,
	marketId = null,
}: {
	sudo: AdminSudoStatus
	sudoCallback: string | null
	packageName: string
	/** The version asked for before; empty for npm's latest. */
	version?: string
	review: PluginReview | null
	pageConflicts: readonly PageConflict[]
	reviewExpired: boolean
	hasMarket?: boolean
	/** The market plugin this install started from. */
	marketId?: string | null
}) {
	const fromMarket = hasMarket && marketId !== null ? marketPluginPage(marketId) : null
	const adminSudo = useAdminSudo(sudo, sudoCallback)
	return (
		<div className="flex flex-col gap-4">
			<StageLink
				to={fromMarket ?? '/admin/plugins'}
				className="text-ink-weak hover:text-ink-strong inline-flex items-center gap-1.5 self-start text-meta"
			>
				<ArrowLeft aria-hidden size={14} />
				{fromMarket === null ? <Trans>返回插件列表</Trans> : <Trans>返回插件详情</Trans>}
			</StageLink>
			{reviewExpired && (
				<Notice tone="warning">
					<Trans>这次审阅已过期，请重新获取。</Trans>
				</Notice>
			)}
			{review === null ? (
				<FetchForm
					packageName={packageName}
					initialVersion={version}
					hasMarket={hasMarket}
					marketId={fromMarket === null ? null : marketId}
				/>
			) : (
				<>
					<AdminSudoPanel sudo={adminSudo} />
					<ReviewDetails review={review} pageConflicts={pageConflicts} />
					<ConfirmPanel
						review={review}
						unlocked={adminSudo.status.active}
						onSudoRequired={(retry) => adminSudo.requestChallenge(retry)}
						leaveTo={fromMarket ?? `${INSTALL_PAGE}?name=${encodeURIComponent(review.packageName)}`}
					/>
				</>
			)}
		</div>
	)
}

function FetchForm({
	packageName,
	initialVersion,
	hasMarket,
	marketId,
}: {
	packageName: string
	initialVersion: string
	hasMarket: boolean
	marketId: string | null
}) {
	const { t, i18n } = useLingui()
	const [name, setName] = useState(packageName)
	const [version, setVersion] = useState(initialVersion)
	const { pending, failure, start } = usePluginReview()

	return (
		<Panel className="border-line-soft flex flex-col gap-3 border px-5 py-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-ink-strong text-heading font-bold">
					<Trans>从 npm 安装插件</Trans>
				</h2>
				{hasMarket && (
					<ButtonLink to="/admin/market" size="sm">
						<Trans>插件市场</Trans>
					</ButtonLink>
				)}
			</div>
			<form
				className="flex flex-wrap items-end gap-2"
				onSubmit={(event) => {
					event.preventDefault()
					const wanted = name.trim()
					void start({
						name: wanted,
						version: version.trim(),
						// Still the plugin picked in the market, so leaving the review leads back to it.
						...(marketId !== null && wanted === packageName && { marketId }),
					})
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
				<Button
					type="submit"
					tone="primary"
					isPending={pending !== null}
					isDisabled={name.trim() === ''}
				>
					{t`下载并审阅`}
				</Button>
			</form>
			{failure && (
				<Notice tone="danger" animate>
					<span className="break-words">{describeInstallFailure(failure, i18n)}</span>
				</Notice>
			)}
		</Panel>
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
							<Trans>已审核</Trans>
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
						{(() => {
							const size = formatBytes(review.totalBytes, i18n.locale)
							const files = review.fileCount
							return (
								<Trans>
									{size}，{files} 个文件
								</Trans>
							)
						})()}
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
				<SectionLabel
					actions={
						review.hasBrowserCode && (
							<Tag tone="neutral">
								<Trans>含前端代码</Trans>
							</Tag>
						)
					}
				>
					<Trans>能力声明</Trans>
				</SectionLabel>
				<p className="text-ink-weak text-meta">
					<Trans>作者声明，仅供参考</Trans>
				</p>
				<Capabilities capabilities={review.capabilities} />
				<PageConflicts conflicts={pageConflicts} />
				{dependencies.length > 0 && (
					<Notice tone="info">
						<Trans>未自动安装的依赖：</Trans>{' '}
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
							<Trans>待执行 {pending} 个迁移（不可撤销）</Trans>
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
					<Trans>无法验证构建仓库</Trans>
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
		</Notice>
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
	onSudoRequired,
	leaveTo,
}: {
	review: PluginReview
	unlocked: boolean
	onSudoRequired: (retry?: () => Promise<void> | void) => void
	/** Where an admin who does not install it goes. */
	leaveTo: string
}) {
	const { t, i18n } = useLingui()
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
			if (result.sudoRequired) onSudoRequired(() => confirm())
			setFailure(result)
			return
		}
		const target = `/admin/plugins?plugin=${encodeURIComponent(result.data.pluginId)}`
		await keepNoticeAcrossReload({ pluginId: result.data.pluginId, message: t`插件已安装` }, () =>
			Promise.resolve(navigate(target)),
		)
	}

	const discard = async () => {
		setPending('discard')
		// An expired review is gone already, so there is nothing to report.
		await mutateAdminRuntimeJson(reviewPath, { method: 'DELETE' })
		setPending(null)
		await navigate(leaveTo, { replace: true })
	}

	return (
		<Panel className="border-line-soft flex flex-col gap-3 border px-5 py-4">
			{review.cooldownBlocked && (
				<Consent checked={overrideCooldown} onChange={setOverrideCooldown}>
					<Trans>发布不足 {cooldownHours} 小时，仍要安装</Trans>
				</Consent>
			)}
			{originChanged && (
				<Consent checked={acknowledgeOrigin} onChange={setAcknowledgeOrigin}>
					<Trans>确认来源变更并继续升级</Trans>
				</Consent>
			)}
			{review.hasDestructiveSql && (
				<Consent checked={acknowledgeSql} onChange={setAcknowledgeSql}>
					<Trans>确认执行可能删除数据的 SQL</Trans>
				</Consent>
			)}
			{failure && (
				<Notice tone="danger" animate>
					<span className="break-words">{describeInstallFailure(failure, i18n)}</span>
				</Notice>
			)}
			<div className="flex flex-wrap items-center justify-end gap-2">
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
					isDisabled={!consented || recalled || over || pending === 'discard'}
					onPress={() => {
						if (unlocked) void confirm()
						else onSudoRequired(() => confirm())
					}}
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

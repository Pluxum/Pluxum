import { Trans, useLingui } from '@lingui/react/macro'
import { ChevronDown, ChevronUp, Code2, Download, FileClock } from 'lucide-react'
import { Fragment, useState } from 'react'
import { data, Form, useNavigation } from 'react-router'

import type { Route } from './+types/admin-audit'
import { UserPicker, type PickedUser } from '../components/admin/fields'
import { StageLink } from '../components/stage/stage'
import {
	Button,
	EmptyState,
	formatDateTime,
	NativeSelect,
	Notice,
	Pager,
	Panel,
	Tag,
	Timestamp,
	useUiTimeZone,
} from '@pluxum/ui'
import { resolveAuditActors } from '../lib/admin-actors.server'
import {
	AUDIT_ACTION_CATALOG,
	AUDIT_TARGET_TYPES,
	describeAuditAction,
	formatAuditDetailPairs,
	formatAuditSummary,
	formatAuditTarget,
	shortenId,
	type AuditActorInfo,
} from '../lib/admin-catalog'
import {
	buildAuditCsvUrl,
	buildAuditQueryString,
	downloadTextFile,
	fetchAdminRuntimeJson,
	type AdminAuditResponse,
} from '../lib/admin-p4'
import { forumApi, pageParam } from '../lib/forum-api.server'
import { timeZoneFromRequest } from '../lib/timezone'

const DEFAULT_PAGE_SIZE = 25

export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const filter = {
		action: url.searchParams.get('action')?.trim() ?? '',
		targetType: url.searchParams.get('targetType')?.trim() ?? '',
		actorId: url.searchParams.get('actorId')?.trim() ?? '',
		since: url.searchParams.get('since')?.trim() ?? '',
		until: url.searchParams.get('until')?.trim() ?? '',
		timeZone: timeZoneFromRequest(request),
		page: pageParam(request),
		pageSize: DEFAULT_PAGE_SIZE,
	}
	const qs = buildAuditQueryString(filter)
	const result = await fetchAdminRuntimeJson<AdminAuditResponse>(request, `/admin/audit${qs}`)
	if (!result.ok) {
		throw data(result.available ? result.message : `HTTP ${result.status}`, {
			status: result.status,
		})
	}
	const audit = result.value
	const actors = audit.items.length > 0 ? await resolveAuditActors(request, audit.items) : {}
	let selectedActor: PickedUser | null = null
	if (filter.actorId !== '') {
		const fromPage = actors[filter.actorId]
		if (fromPage) {
			selectedActor = {
				id: fromPage.id,
				handle: fromPage.handle,
				displayName: fromPage.displayName,
			}
		} else {
			const profile = await forumApi.userProfile(request, filter.actorId)
			if (profile.ok) {
				selectedActor = {
					id: profile.value.user.id,
					handle: profile.value.user.handle,
					displayName: profile.value.user.displayName,
				}
			}
		}
	}
	return {
		filter,
		audit,
		actors,
		selectedActor,
	}
}

export default function AdminAuditRoute({ loaderData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const timeZone = useUiTimeZone()
	const navigation = useNavigation()
	const { filter, audit, actors, selectedActor } = loaderData
	const [pickedActor, setPickedActor] = useState<PickedUser | null>(selectedActor)
	const [trackedActorId, setTrackedActorId] = useState(filter.actorId)
	if (trackedActorId !== filter.actorId) {
		setTrackedActorId(filter.actorId)
		setPickedActor(selectedActor)
	}
	const [expandedId, setExpandedId] = useState<string | null>(null)
	const [rawJsonId, setRawJsonId] = useState<string | null>(null)
	const searching = navigation.location?.pathname === '/admin/audit'
	const items = audit.items
	const total = audit.total
	const page = audit.page ?? filter.page
	const pageSize = audit.pageSize ?? DEFAULT_PAGE_SIZE
	const hasFilter =
		filter.action !== '' ||
		filter.targetType !== '' ||
		filter.actorId !== '' ||
		filter.since !== '' ||
		filter.until !== ''
	const knownTargetTypeValues = new Set(AUDIT_TARGET_TYPES.map((item) => item.value))
	const hasCustomTargetType =
		filter.targetType !== '' && !knownTargetTypeValues.has(filter.targetType)

	const exportJson = () => {
		downloadTextFile(
			'admin-audit.json',
			JSON.stringify(items, null, 2),
			'application/json;charset=utf-8',
		)
	}

	const csvExportUrl = buildAuditCsvUrl(filter)

	return (
		<div className="flex flex-col gap-4">
			<Form method="get" role="search" className="flex flex-wrap items-center gap-2">
				<input
					key={`action:${filter.action}`}
					type="text"
					name="action"
					list="audit-action-suggestions"
					defaultValue={filter.action}
					aria-label={t`操作类型`}
					placeholder={t`操作类型`}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 basis-56 border outline-none"
				/>
				<datalist id="audit-action-suggestions">
					{AUDIT_ACTION_CATALOG.map((item) => (
						<option key={item.action} value={item.action}>
							{i18n._(item.label)}
						</option>
					))}
				</datalist>

				<NativeSelect
					key={`targetType:${filter.targetType}`}
					name="targetType"
					defaultValue={filter.targetType}
					aria-label={t`目标类型`}
					className="w-36"
				>
					<option value="">{t`全部目标`}</option>
					{AUDIT_TARGET_TYPES.map((item) => (
						<option key={item.value} value={item.value}>
							{i18n._(item.label)}
						</option>
					))}
					{hasCustomTargetType && <option value={filter.targetType}>{filter.targetType}</option>}
				</NativeSelect>

				<input type="hidden" name="actorId" value={pickedActor?.id ?? ''} />
				<UserPicker picked={pickedActor} onPick={setPickedActor} className="w-48" />

				<input
					key={`since:${filter.since}`}
					type="date"
					name="since"
					defaultValue={filter.since}
					aria-label={t`开始日期`}
					title={t`开始日期`}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-36 border outline-none"
				/>
				<input
					key={`until:${filter.until}`}
					type="date"
					name="until"
					defaultValue={filter.until}
					aria-label={t`结束日期`}
					title={t`结束日期`}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-36 border outline-none"
				/>

				<Button type="submit" tone="secondary" isPending={searching}>
					<Trans>筛选</Trans>
				</Button>
				{hasFilter && (
					<StageLink to="/admin/audit" className="button button--ghost button--sm">
						<Trans>重置</Trans>
					</StageLink>
				)}

				<div className="ml-auto flex items-center gap-2">
					<span className="text-ink-faint text-meta tabular-nums">{t`${total} 条记录`}</span>
					<Button
						type="button"
						size="sm"
						tone="ghost"
						isDisabled={items.length === 0}
						onPress={exportJson}
					>
						<Download aria-hidden size={14} />
						<Trans>JSON（当前页）</Trans>
					</Button>
					{items.length === 0 ? (
						<Button type="button" size="sm" tone="ghost" isDisabled>
							<Download aria-hidden size={14} />
							CSV
						</Button>
					) : (
						<a
							href={csvExportUrl}
							download="pluxum-audit.csv"
							className="button button--ghost button--sm"
						>
							<Download aria-hidden size={14} />
							CSV
						</a>
					)}
				</div>
			</Form>

			<Notice tone="info">
				<span className="text-meta">
					<Trans>
						封禁、解封与举报处理记录在{' '}
						<StageLink to="/moderation?tab=logs" className="text-ink-strong font-bold underline">
							审核日志
						</StageLink>{' '}
						里。
					</Trans>
				</span>
			</Notice>

			{items.length === 0 ? (
				<EmptyState icon={FileClock} title={t`没有匹配的审计记录`} />
			) : (
				<>
					<Panel className="border-line-soft overflow-x-auto border">
						<table className="w-full text-left text-ui">
							<thead className="border-line-soft text-ink-faint border-b text-meta">
								<tr>
									<th className="px-3.5 py-2.5 font-normal">
										<Trans>时间</Trans>
									</th>
									<th className="px-3.5 py-2.5 font-normal">
										<Trans>操作人</Trans>
									</th>
									<th className="px-3.5 py-2.5 font-normal">
										<Trans>操作</Trans>
									</th>
									<th className="px-3.5 py-2.5 font-normal">
										<Trans>目标对象</Trans>
									</th>
									<th className="px-3.5 py-2.5 font-normal">
										<Trans>摘要</Trans>
									</th>
									<th className="px-3.5 py-2.5 text-right font-normal">
										<Trans>详情</Trans>
									</th>
								</tr>
							</thead>
							<tbody className="divide-line-soft divide-y">
								{items.map((entry) => {
									const expanded = expandedId === entry.id
									const showingRaw = rawJsonId === entry.id
									const actionMeta = describeAuditAction(i18n, entry.action)
									const actor: AuditActorInfo | undefined = entry.actorId
										? actors[entry.actorId]
										: undefined
									const target = formatAuditTarget(entry, i18n, actors)
									const exactTime = formatDateTime(entry.createdAt, i18n.locale, timeZone)
									const detailPairs = formatAuditDetailPairs(entry, i18n, timeZone)
									const hasRawDetail = entry.detail !== undefined && entry.detail !== null

									return (
										<Fragment key={entry.id}>
											<tr className={expanded ? 'bg-selected/25' : 'hover:bg-hover/50'}>
												<td className="px-3.5 py-3 align-top whitespace-nowrap">
													<Timestamp
														iso={entry.createdAt}
														className="text-ink-strong block text-meta"
													/>
													{exactTime && (
														<span className="text-ink-faint mt-0.5 block text-micro tabular-nums">
															{exactTime}
														</span>
													)}
												</td>
												<td className="px-3.5 py-3 align-top whitespace-nowrap">
													{entry.actorId ? (
														actor ? (
															<StageLink
																to={`/admin/users/${encodeURIComponent(actor.id)}`}
																title={actor.id}
																className="group block"
															>
																<span className="text-ink-strong group-hover:text-accent block font-bold">
																	{actor.displayName}
																</span>
																<span className="text-ink-faint block text-micro">
																	@{actor.handle}
																</span>
															</StageLink>
														) : (
															<StageLink
																to={`/admin/users/${encodeURIComponent(entry.actorId)}`}
																title={entry.actorId}
																className="text-accent font-mono text-meta hover:underline"
															>
																{shortenId(entry.actorId)}
															</StageLink>
														)
													) : (
														<span className="text-ink-strong">
															<Trans>系统</Trans>
														</span>
													)}
												</td>
												<td className="px-3.5 py-3 align-top whitespace-nowrap">
													<span title={entry.action}>
														<Tag
															tone={actionMeta.tone}
															className={!actionMeta.known ? 'font-mono' : ''}
														>
															{actionMeta.label}
														</Tag>
													</span>
													{actionMeta.known && (
														<span className="text-ink-faint mt-1 block font-mono text-micro">
															{entry.action}
														</span>
													)}
												</td>
												<td className="px-3.5 py-3 align-top whitespace-nowrap">
													{target ? (
														<div>
															<span className="text-ink-faint block text-micro">
																{target.kindLabel}
															</span>
															{target.to ? (
																<StageLink
																	to={target.to}
																	title={entry.targetId ?? undefined}
																	className="text-ink-strong hover:text-accent font-bold"
																>
																	{target.primary}
																</StageLink>
															) : (
																<span className="text-ink-strong font-mono text-meta">
																	{target.primary}
																</span>
															)}
															{target.secondary && (
																<span className="text-ink-faint block text-micro">
																	{target.secondary}
																</span>
															)}
														</div>
													) : (
														<span className="text-ink-faint">—</span>
													)}
												</td>
												<td className="text-ink min-w-[220px] px-3.5 py-3 align-top text-ui">
													{formatAuditSummary(entry, i18n, timeZone)}
												</td>
												<td className="px-3.5 py-3 text-right align-top whitespace-nowrap">
													<Button
														type="button"
														size="sm"
														tone="ghost"
														aria-expanded={expanded}
														onPress={() => {
															setExpandedId(expanded ? null : entry.id)
															if (expanded && rawJsonId === entry.id) setRawJsonId(null)
														}}
													>
														{expanded ? (
															<>
																<ChevronUp aria-hidden size={14} />
																<Trans>收起</Trans>
															</>
														) : (
															<>
																<ChevronDown aria-hidden size={14} />
																<Trans>详情</Trans>
															</>
														)}
													</Button>
												</td>
											</tr>
											{expanded && (
												<tr className="bg-page/45">
													<td colSpan={6} className="px-4 py-4">
														<div className="flex flex-col gap-3">
															<dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 text-meta sm:grid-cols-2 lg:grid-cols-4">
																<div>
																	<dt className="text-ink-faint text-micro">
																		<Trans>操作代码</Trans>
																	</dt>
																	<dd className="text-ink-strong font-mono">{entry.action}</dd>
																</div>
																<div>
																	<dt className="text-ink-faint text-micro">
																		<Trans>记录编号</Trans>
																	</dt>
																	<dd
																		className="text-ink-strong truncate font-mono"
																		title={entry.id}
																	>
																		{entry.id}
																	</dd>
																</div>
																<div>
																	<dt className="text-ink-faint text-micro">
																		<Trans>操作人标识</Trans>
																	</dt>
																	<dd
																		className="text-ink-strong truncate font-mono"
																		title={entry.actorId ?? undefined}
																	>
																		{entry.actorId ?? t`系统`}
																	</dd>
																</div>
																<div>
																	<dt className="text-ink-faint text-micro">
																		<Trans>目标标识</Trans>
																	</dt>
																	<dd
																		className="text-ink-strong truncate font-mono"
																		title={
																			entry.targetType
																				? `${entry.targetType}:${entry.targetId ?? ''}`
																				: undefined
																		}
																	>
																		{entry.targetType
																			? `${entry.targetType}${entry.targetId ? `:${entry.targetId}` : ''}`
																			: '—'}
																	</dd>
																</div>
															</dl>

															{detailPairs.length > 0 && (
																<div className="border-line-soft border-t pt-3">
																	<p className="text-ink-faint mb-2 text-micro">
																		<Trans>详细信息</Trans>
																	</p>
																	<dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-meta sm:grid-cols-2 lg:grid-cols-3">
																		{detailPairs.map((pair) => (
																			<div key={pair.key} className="min-w-0">
																				<dt className="text-ink-faint text-micro">{pair.label}</dt>
																				<dd
																					className={`text-ink-strong break-words ${pair.mono ? 'font-mono' : ''}`}
																				>
																					{pair.value}
																				</dd>
																			</div>
																		))}
																	</dl>
																</div>
															)}

															{hasRawDetail && (
																<div className="border-line-soft flex flex-col gap-2 border-t pt-2.5">
																	<div>
																		<Button
																			type="button"
																			size="sm"
																			tone="ghost"
																			onPress={() => setRawJsonId(showingRaw ? null : entry.id)}
																		>
																			<Code2 aria-hidden size={14} />
																			{showingRaw ? (
																				<Trans>隐藏原始 JSON</Trans>
																			) : (
																				<Trans>查看原始 JSON</Trans>
																			)}
																		</Button>
																	</div>
																	{showingRaw && (
																		<pre className="border-line bg-page text-ink overflow-x-auto rounded-[2px] border p-3 font-mono text-micro">
																			{JSON.stringify(entry.detail, null, 2)}
																		</pre>
																	)}
																</div>
															)}
														</div>
													</td>
												</tr>
											)}
										</Fragment>
									)
								})}
							</tbody>
						</table>
					</Panel>
					<Pager page={page} pageSize={pageSize} total={total} />
				</>
			)}
		</div>
	)
}

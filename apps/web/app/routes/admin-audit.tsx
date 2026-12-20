import { Trans, useLingui } from '@lingui/react/macro'
import { Download, FileClock } from 'lucide-react'
import { Fragment, useState } from 'react'
import { data, Form, useNavigation } from 'react-router'

import type { Route } from './+types/admin-audit'
import { StageLink } from '../components/stage/stage'
import { Button, EmptyState, Pager, Panel, Tag, Timestamp } from '@pluxum/ui'
import {
	buildAuditCsvUrl,
	buildAuditQueryString,
	downloadTextFile,
	fetchAdminRuntimeJson,
	summarizeAuditDetail,
	type AdminAuditEntry,
	type AdminAuditResponse,
} from '../lib/admin-p4'
import { pageParam } from '../lib/forum-api.server'

const DEFAULT_PAGE_SIZE = 25

export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const filter = {
		action: url.searchParams.get('action')?.trim() ?? '',
		targetType: url.searchParams.get('targetType')?.trim() ?? '',
		actorId: url.searchParams.get('actorId')?.trim() ?? '',
		page: pageParam(request),
		pageSize: DEFAULT_PAGE_SIZE,
	}
	const qs = buildAuditQueryString(filter)
	const result = await fetchAdminRuntimeJson<AdminAuditResponse>(request, `/admin/audit${qs}`)
	if (!result.ok && result.available) {
		throw data(result.message, { status: result.status })
	}
	return {
		available: result.ok,
		filter,
		audit: result.ok
			? result.value
			: {
					items: [] as readonly AdminAuditEntry[],
					total: 0,
					page: filter.page,
					pageSize: DEFAULT_PAGE_SIZE,
				},
	}
}

export default function AdminAuditRoute({ loaderData }: Route.ComponentProps) {
	const { t } = useLingui()
	const navigation = useNavigation()
	const { available, filter, audit } = loaderData
	const [expandedId, setExpandedId] = useState<string | null>(null)
	const searching = navigation.location?.pathname === '/admin/audit'
	const items = audit.items
	const total = audit.total
	const page = audit.page ?? filter.page
	const pageSize = audit.pageSize ?? DEFAULT_PAGE_SIZE
	const hasFilter = filter.action !== '' || filter.targetType !== '' || filter.actorId !== ''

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
					defaultValue={filter.action}
					aria-label={t`操作类型`}
					placeholder={t`操作类型（如 config.update）`}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 basis-48 border outline-none"
				/>
				<input
					key={`targetType:${filter.targetType}`}
					type="text"
					name="targetType"
					defaultValue={filter.targetType}
					aria-label={t`目标类型`}
					placeholder={t`目标类型`}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-40 border outline-none"
				/>
				<input
					key={`actorId:${filter.actorId}`}
					type="text"
					name="actorId"
					defaultValue={filter.actorId}
					aria-label={t`操作人 ID`}
					placeholder={t`操作人 ID`}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-40 border outline-none"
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
						JSON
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

			{!available ? (
				<EmptyState
					icon={FileClock}
					title={t`审计日志接口尚未接入`}
					hint={t`后端尚未提供 /api/forum/admin/audit 响应，接入后将在此处显示可筛选、可导出的管理操作记录。`}
				/>
			) : items.length === 0 ? (
				<EmptyState icon={FileClock} title={t`没有匹配的审计记录`} />
			) : (
				<>
					<Panel className="border-line-soft overflow-x-auto border">
						<table className="w-full text-left text-ui">
							<thead className="border-line-soft text-ink-faint border-b text-meta">
								<tr>
									<th className="px-3 py-2 font-normal">
										<Trans>时间</Trans>
									</th>
									<th className="px-3 py-2 font-normal">
										<Trans>操作人</Trans>
									</th>
									<th className="px-3 py-2 font-normal">
										<Trans>操作</Trans>
									</th>
									<th className="px-3 py-2 font-normal">
										<Trans>目标</Trans>
									</th>
									<th className="px-3 py-2 font-normal">
										<Trans>摘要</Trans>
									</th>
									<th className="px-3 py-2 text-right font-normal">
										<Trans>详情</Trans>
									</th>
								</tr>
							</thead>
							<tbody className="divide-line-soft divide-y">
								{items.map((entry) => {
									const expanded = expandedId === entry.id
									const hasDetail =
										entry.detail !== undefined &&
										entry.detail !== null &&
										Object.keys(entry.detail).length > 0
									return (
										<Fragment key={entry.id}>
											<tr>
												<td className="text-ink-faint px-3 py-2.5 text-micro whitespace-nowrap">
													<Timestamp iso={entry.createdAt} />
												</td>
												<td className="px-3 py-2.5 whitespace-nowrap">
													{entry.actorId ? (
														<StageLink
															to={`/admin/users/${encodeURIComponent(entry.actorId)}`}
															title={entry.actorId}
															className="text-accent font-mono text-meta hover:underline"
														>
															{entry.actorId}
														</StageLink>
													) : (
														<span className="text-ink-strong">{t`系统`}</span>
													)}
												</td>
												<td className="px-3 py-2.5 whitespace-nowrap">
													<Tag tone="neutral" className="font-mono">
														{entry.action}
													</Tag>
												</td>
												<td className="text-ink-weak px-3 py-2.5 font-mono text-meta whitespace-nowrap">
													{entry.targetType ?? '—'}
													{entry.targetId ? `:${entry.targetId}` : ''}
												</td>
												<td className="text-ink max-w-sm truncate px-3 py-2.5">
													{summarizeAuditDetail(entry)}
												</td>
												<td className="px-3 py-2.5 text-right whitespace-nowrap">
													{hasDetail ? (
														<Button
															type="button"
															size="sm"
															tone="ghost"
															aria-expanded={expanded}
															onPress={() => setExpandedId(expanded ? null : entry.id)}
														>
															{expanded ? <Trans>收起</Trans> : <Trans>展开</Trans>}
														</Button>
													) : (
														<span className="text-ink-faint text-micro">—</span>
													)}
												</td>
											</tr>
											{expanded && hasDetail && (
												<tr className="bg-page/40">
													<td colSpan={6} className="px-3 py-3">
														<pre className="border-line bg-page text-ink overflow-x-auto rounded-[2px] border p-3 font-mono text-micro">
															{JSON.stringify(entry.detail, null, 2)}
														</pre>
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

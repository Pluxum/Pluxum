import type {
	AdminPermissionCheckDto,
	AdminPermissionCheckTarget,
	AdminPermissionNodeDto,
	AdminPermissionResultDto,
	AdminRolesDto,
	PermissionTraceStep,
} from '@pluxum/domain'
import { Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import {
	IMPLIED_ROLES,
	scopeName,
	sourceText,
	tierName,
	useAdminNames,
	useRoleName,
	type Names,
} from '../../lib/admin'
import {
	permissionGroupLabel,
	permissionNodeDescription,
	permissionNodeLabel,
} from '../../lib/permission-labels'
import { apiErrorTextOfBody, FormError, NativeSelect, Panel, Tag } from '@pluxum/ui'
import { RoleDot } from '../forum/role-manager'
import { StageLink } from '../stage/stage'
import { ScopeSelect, Segmented, UserPicker, type PickedUser } from './fields'
import { Rows } from './rows'

type Show = 'all' | 'allowed' | 'denied'

// Unlike `ROW` it never wraps: the answer stays at the end of its own line.
const LINE = 'flex items-center gap-3 px-3 py-2.5'

/**
 * Everything a guest, an account or a role may do, and which grant decides each. It answers as
 * soon as a target is picked; a row opens onto the rules that were weighed.
 */
export function PermissionCheck({
	view,
	userId,
}: {
	view: AdminRolesDto
	/** Checks this account only, with its groups folded: the page around it says who it is. */
	userId?: string
}) {
	const { t, i18n } = useLingui()
	const roleName = useRoleName()
	const names = useAdminNames(view)
	const [kind, setKind] = useState<AdminPermissionCheckTarget['kind']>('guest')
	const [user, setUser] = useState<PickedUser | null>(null)
	const [roleId, setRoleId] = useState('member')
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const [show, setShow] = useState<Show>('all')
	const [filter, setFilter] = useState('')
	const [openNode, setOpenNode] = useState<string | null>(null)
	/** Groups the viewer opened or folded by hand. */
	const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())

	const target: AdminPermissionCheckTarget | null =
		userId !== undefined
			? { kind: 'user', userId }
			: kind === 'guest'
				? { kind }
				: kind === 'role'
					? { kind, roleId }
					: user === null
						? null
						: { kind, userId: user.id }

	const check = useQuery({
		// Under `admin`, so a change made on these pages asks again.
		queryKey: ['admin', 'permission-check', target, categoryId],
		enabled: target !== null,
		queryFn: async ({ signal }) => {
			const response = await fetch('/api/forum/admin/permissions/check', {
				method: 'POST',
				headers: { accept: 'application/json', 'content-type': 'application/json' },
				body: JSON.stringify({ target, categoryId }),
				signal,
			})
			const body: unknown = await response.json().catch(() => null)
			if (!response.ok) throw new Error(apiErrorTextOfBody(i18n, body) ?? t`检查失败`)
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the admin API's own DTO
			return body as AdminPermissionCheckDto
		},
	})

	const results = new Map(check.data?.results.map((result) => [result.node, result]))
	const total = results.size
	const allowed = [...results.values()].filter((result) => result.allowed).length
	const denied = total - allowed
	const isGuest = check.data?.subject.roles.every((role) => role === 'guest') === true
	const canView = results.get('category.view')?.allowed !== false

	/** Why the answer is what it is, in one line. */
	const reason = (result: AdminPermissionResultDto, node: AdminPermissionNodeDto) => {
		if (result.allowed === result.resolution.value) {
			return sourceText(i18n, result.resolution.source, names)
		}
		if (result.allowed) return t`由其他规则放行`
		if (isGuest && !node.guestAllowed) return t`游客不能执行这项操作`
		if (categoryId !== null && !canView) return t`看不到这个版块`
		return t`被其他限制拦下，例如封禁或邮箱未验证`
	}

	const query = filter.trim().toLowerCase()
	const narrowed = query !== '' || show !== 'all'
	const groups = view.groups
		.map((group) => {
			const nodes = group.nodes.flatMap((node) => {
				const result = results.get(node.node)
				return result === undefined ? [] : [{ node, result }]
			})
			return {
				group,
				count: nodes.length,
				allowed: nodes.filter((item) => item.result.allowed).length,
				shown: nodes.filter(
					({ node, result }) =>
						(show === 'all' || result.allowed === (show === 'allowed')) &&
						(query === '' ||
							permissionNodeLabel(i18n, node).toLowerCase().includes(query) ||
							node.label.toLowerCase().includes(query) ||
							node.node.includes(query)),
				),
			}
		})
		.filter((entry) => entry.shown.length > 0)

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				{userId === undefined && (
					<>
						<Segmented
							name="check-target"
							label={t`检查对象`}
							value={kind}
							onChange={setKind}
							options={[
								{ id: 'guest', label: t`游客` },
								{ id: 'user', label: t`用户` },
								{ id: 'role', label: t`角色` },
							]}
						/>
						{kind === 'user' && <UserPicker picked={user} onPick={setUser} className="w-56" />}
						{kind === 'role' && (
							<NativeSelect
								aria-label={t`角色`}
								className="w-36"
								value={roleId}
								onChange={(event) => setRoleId(event.currentTarget.value)}
							>
								{view.roles.map((role) => (
									<option key={role.id} value={role.id}>
										{roleName(role.id)}
									</option>
								))}
							</NativeSelect>
						)}
					</>
				)}
				<ScopeSelect
					categories={view.categories}
					value={categoryId}
					onChange={(next) => {
						setCategoryId(next)
						setOpenNode(null)
					}}
					className="w-40"
				/>
			</div>

			{target === null ? (
				<p className="text-ink-weak text-meta">
					<Trans>选择一个用户查看权限</Trans>
				</p>
			) : check.data === undefined ? (
				check.isError ? (
					<FormError message={check.error.message} />
				) : (
					<p className="text-ink-weak text-meta">
						<Trans>检查中…</Trans>
					</p>
				)
			) : (
				<>
					{userId === undefined && (
						<Subject view={view} target={target} subject={check.data.subject} names={names} />
					)}
					<div className="flex flex-wrap items-center gap-2">
						<Segmented
							name={`check-show-${userId ?? ''}`}
							label={t`筛选结果`}
							value={show}
							onChange={(next) => {
								setShow(next)
								setFolds(new Map())
							}}
							options={[
								{ id: 'all', label: t`全部 ${total}` },
								{ id: 'allowed', label: t`允许 ${allowed}` },
								{ id: 'denied', label: t`拒绝 ${denied}` },
							]}
						/>
						<input
							type="search"
							value={filter}
							onChange={(event) => {
								setFilter(event.currentTarget.value)
								setFolds(new Map())
							}}
							aria-label={t`筛选权限`}
							placeholder={t`筛选权限`}
							className="input min-w-0 flex-1 basis-40"
						/>
					</div>
					{groups.length === 0 && (
						<p className="text-ink-weak text-meta">
							<Trans>没有匹配的权限</Trans>
						</p>
					)}
					{groups.map(({ group, count, allowed: held, shown }) => {
						const open = folds.get(group.id) ?? (userId === undefined || narrowed)
						return (
							<section key={group.id}>
								<button
									type="button"
									aria-expanded={open}
									onClick={() => setFolds(new Map(folds).set(group.id, !open))}
									className={`flex min-h-7 w-full cursor-pointer items-center gap-2 text-left ${open ? 'mb-2' : ''}`}
								>
									<Chevron open={open} />
									<span className="section-label flex-1">{permissionGroupLabel(i18n, group)}</span>
									<span className="text-ink-faint text-micro tabular-nums">
										<Trans>
											允许 {held} / {count}
										</Trans>
									</span>
								</button>
								{open && (
									<Rows>
										{shown.map(({ node, result }) => {
											const steps = result.resolution.trace ?? []
											const expanded = openNode === node.node && steps.length > 0
											const summary = (
												<>
													<Chevron open={expanded} hidden={steps.length === 0} />
													<span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
														<span className="text-ink-strong basis-44">
															{permissionNodeLabel(i18n, node)}
														</span>
														<span className="text-ink-faint text-micro">
															{reason(result, node)}
														</span>
													</span>
													<Tag tone={result.allowed ? 'success' : 'danger'}>
														{result.allowed ? t({ message: '允许', context: 'result' }) : t`拒绝`}
													</Tag>
												</>
											)
											const description = permissionNodeDescription(i18n, node)
											return (
												<li key={node.node} title={description === '' ? undefined : description}>
													{steps.length === 0 ? (
														<div className={LINE}>{summary}</div>
													) : (
														<button
															type="button"
															aria-expanded={expanded}
															onClick={() => setOpenNode(expanded ? null : node.node)}
															className={`${LINE} hover:bg-hover w-full cursor-pointer text-left`}
														>
															{summary}
														</button>
													)}
													{expanded && <Trace steps={steps} names={names} />}
												</li>
											)
										})}
									</Rows>
								)}
							</section>
						)
					})}
				</>
			)}
		</div>
	)
}

function Chevron({ open, hidden }: { open: boolean; hidden?: boolean }) {
	return (
		<ChevronRight
			aria-hidden
			size={14}
			className={`text-ink-faint shrink-0 transition-transform ${open ? 'rotate-90' : ''} ${
				hidden === true ? 'invisible' : ''
			}`}
		/>
	)
}

/** Who the answers are for: the roles the target acts with. */
function Subject({
	view,
	target,
	subject,
	names,
}: {
	view: AdminRolesDto
	target: AdminPermissionCheckTarget
	subject: AdminPermissionCheckDto['subject']
	names: Names
}) {
	const { i18n } = useLingui()
	const chip = (roleId: string, key: string, scope?: ReactNode) => (
		<Tag key={key}>
			<RoleDot role={view.roles.find((role) => role.id === roleId)} />
			{names.role(roleId)}
			{scope}
		</Tag>
	)
	// A role is checked as a member holding only it.
	const checked =
		target.kind === 'role' ? view.roles.find((role) => role.id === target.roleId) : undefined
	const parents = checked?.parents ?? []
	const grants = subject.grantCount

	return (
		<Panel className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 text-meta">
			{subject.roles.every((role) => role === 'guest') ? (
				<span className="text-ink">
					<Trans>没有登录的访客</Trans>
				</span>
			) : target.kind === 'role' ? (
				<>
					<span className="text-ink">
						{checked === undefined || IMPLIED_ROLES.has(checked.id) ? (
							<Trans>没有额外角色的成员</Trans>
						) : (
							<Trans>只持有这个角色的成员</Trans>
						)}
					</span>
					{checked !== undefined && !IMPLIED_ROLES.has(checked.id) && chip(checked.id, checked.id)}
					{parents.length > 0 && (
						<>
							<span className="text-ink-faint">
								<Trans>继承自</Trans>
							</span>
							{parents.map((parent) => chip(parent, `parent-${parent}`))}
						</>
					)}
				</>
			) : (
				<>
					{subject.roles.map((role) => chip(role, role))}
					{subject.scopedRoles.map((entry) =>
						chip(
							entry.roleId,
							`${entry.roleId}|${entry.categoryId}`,
							<span className="text-ink-faint">{scopeName(i18n, entry.categoryId, names)}</span>,
						),
					)}
					{grants > 0 && (
						<span className="text-ink-weak">
							<Trans>单独授权 {grants} 项</Trans>
						</span>
					)}
					{target.kind === 'user' && (
						<StageLink
							to={`/admin/users/${target.userId}`}
							className="text-accent ml-auto hover:underline"
						>
							<Trans>管理这个账号</Trans>
						</StageLink>
					)}
				</>
			)}
		</Panel>
	)
}

// An exact grant is the row itself; only a wildcard says something more.
const wildcard = (step: PermissionTraceStep) =>
	step.pattern?.endsWith('*') === true ? step.pattern : ''

/** Every rule that matched, in the order they are weighed; the one that decided stands out. */
function Trace({ steps, names }: { steps: readonly PermissionTraceStep[]; names: Names }) {
	const { t, i18n } = useLingui()
	const wildcards = steps.some((step) => wildcard(step) !== '')
	return (
		<div className="border-line-soft bg-page/40 overflow-x-auto border-t">
			<table className="w-full text-left text-meta">
				<thead className="text-ink-faint">
					<tr>
						<th className="px-3 py-1.5 font-normal">{t`层级`}</th>
						<th className="px-3 py-1.5 font-normal">{t`角色`}</th>
						<th className="px-3 py-1.5 font-normal">{t`范围`}</th>
						{wildcards && <th className="px-3 py-1.5 font-normal">{t`通配符`}</th>}
						<th className="px-3 py-1.5 font-normal">{t`结果`}</th>
					</tr>
				</thead>
				<tbody>
					{steps.map((step) => (
						<tr
							key={`${step.tier}|${step.roleId ?? ''}|${String(step.scoped)}|${step.categoryId ?? ''}|${step.pattern ?? ''}`}
							className={`border-line-soft border-t ${step.decided ? 'text-ink-strong font-bold' : 'text-ink-weak'}`}
						>
							<td className="px-3 py-1.5">{tierName(i18n, step)}</td>
							<td className="px-3 py-1.5">
								{step.roleId === undefined ? '' : names.role(step.roleId)}
							</td>
							<td className="px-3 py-1.5">{scopeName(i18n, step.categoryId, names)}</td>
							{wildcards && <td className="px-3 py-1.5 font-mono">{wildcard(step)}</td>}
							<td className="px-3 py-1.5">{step.value ? t`允许` : t`禁止`}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	)
}

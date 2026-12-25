import type { AdminRoleDto, AdminRolesDto } from '@pluxum/domain'
import { msg, t as tm } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { data, useSearchParams } from 'react-router'

import type { Route } from './+types/admin-role'
import { Check, choiceOf, ScopeSelect, Segmented, valueOfChoice } from '../components/admin/fields'
import { Members } from '../components/admin/members'
import { RoleForm } from '../components/admin/role-form'
import { ROW, Rows } from '../components/admin/rows'
import { GrantSaveBar } from '../components/admin/save-bar'
import { RoleDot } from '../components/forum/role-manager'
import { StageLink, useStageNavigate } from '../components/stage/stage'
import { Button, Crumbs, MetaItem, MetaList, Notice, SectionLabel, Tag } from '@pluxum/ui'
import {
	ADMIN_PROTECTED_NODES,
	compileAdminModel,
	draftedGrant,
	mayStage,
	IMPLIED_ROLES,
	previewRole,
	sourceText,
	stageGrant,
	useAdminNames,
	useRoleName,
	type GrantDraftItem,
} from '../lib/admin'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { i18nFromRequest } from '../lib/i18n.server'
import {
	permissionGroupLabel,
	permissionNodeDescription,
	permissionNodeLabel,
} from '../lib/permission-labels'

export async function loader({ request, params }: Route.LoaderArgs) {
	const view = orThrow(await forumApi.adminRoles(request))
	const role = view.roles.find((item) => item.id === params.roleId)
	if (role === undefined) {
		throw data(tm(await i18nFromRequest(request))`角色不存在`, { status: 404 })
	}
	// `guest` and `member` are implied, so they have no member list.
	const members = IMPLIED_ROLES.has(role.id)
		? null
		: orThrow(await forumApi.adminRoleMembers(request, role.id))
	return { view, role, members }
}

export default function AdminRoleRoute({ loaderData }: Route.ComponentProps) {
	// Unsaved edits belong to one role.
	return <RolePage key={loaderData.role.id} {...loaderData} />
}

const TABS: ReadonlyArray<Readonly<{ id: string; label: MessageDescriptor }>> = [
	{ id: 'grants', label: msg`权限` },
	{ id: 'members', label: msg`成员` },
	{ id: 'settings', label: msg`设置` },
]

function RolePage({
	view,
	role,
	members,
}: Readonly<{
	view: AdminRolesDto
	role: AdminRoleDto
	members: Route.ComponentProps['loaderData']['members']
}>) {
	const { t, i18n } = useLingui()
	const roleName = useRoleName()
	const navigate = useStageNavigate()
	const [search] = useSearchParams()
	const tabs = TABS.filter((entry) => entry.id !== 'members' || members !== null)
	const tab = tabs.find((entry) => entry.id === search.get('tab'))?.id ?? 'grants'
	const [draft, setDraft] = useState<Map<string, GrantDraftItem>>(() => new Map())
	const name = roleName(role.id)

	return (
		<div className="flex flex-col gap-4">
			<div>
				<Crumbs items={[{ label: t`角色`, to: '/admin/roles' }, { label: name }]} />
				<div className="flex items-center gap-2">
					<RoleDot role={role} />
					<h2 className="text-ink-strong text-heading font-bold">{name}</h2>
					{role.builtIn && <Tag>{t`内置`}</Tag>}
				</div>
			</div>
			<nav className="flex gap-1 text-meta">
				{tabs.map((entry) => (
					<StageLink
						key={entry.id}
						to={entry.id === 'grants' ? `/admin/roles/${role.id}` : `?tab=${entry.id}`}
						aria-current={tab === entry.id ? 'page' : undefined}
						className={`rounded-[2px] px-2.5 py-1 ${
							tab === entry.id
								? 'bg-selected text-ink-strong font-bold'
								: 'text-ink-weak hover:text-ink-strong'
						}`}
					>
						{i18n._(entry.label)}
					</StageLink>
				))}
			</nav>

			{tab === 'grants' && <Grants view={view} role={role} draft={draft} setDraft={setDraft} />}
			{tab === 'members' && members !== null && (
				<Members
					members={members.map((member) => ({ ...member, roleId: role.id }))}
					roles={view.roles}
					categories={view.categories}
					viewer={view.viewer}
					roleId={role.id}
				/>
			)}
			{tab === 'settings' && (
				<RoleForm view={view} role={role} onDeleted={() => navigate('/admin/roles')} />
			)}
			<GrantSaveBar view={view} draft={draft} onReset={() => setDraft(new Map())} />
		</div>
	)
}

/** One role's grants, globally or inside one category. */
function Grants({
	view,
	role,
	draft,
	setDraft,
}: {
	view: AdminRolesDto
	role: AdminRoleDto
	draft: Map<string, GrantDraftItem>
	setDraft: (next: Map<string, GrantDraftItem>) => void
}) {
	const { t, i18n } = useLingui()
	const names = useAdminNames(view)
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const [filter, setFilter] = useState('')
	const [onlySet, setOnlySet] = useState(false)
	const model = compileAdminModel(view, draft)
	const valueOf = (node: string) => draftedGrant(view, draft, role.id, node, categoryId)
	const may = (node: string, value: boolean | null) =>
		mayStage(view, { roleId: role.id, node, categoryId, value })
	const stage = (node: string, value: boolean | null) =>
		setDraft(stageGrant(view, new Map(draft), { roleId: role.id, node, categoryId, value }))
	const counts = new Map<string | null, number>()
	for (const grant of role.grants) {
		counts.set(grant.categoryId, (counts.get(grant.categoryId) ?? 0) + 1)
	}
	const query = filter.trim().toLowerCase()
	const guest = role.id === 'guest'
	const groups = view.groups
		.map((group) => ({
			...group,
			nodes: group.nodes.filter(
				(node) =>
					(categoryId === null || node.contextual) &&
					(!guest || node.guestAllowed) &&
					(!onlySet || valueOf(node.node) !== null) &&
					(query === '' ||
						permissionNodeLabel(i18n, node).toLowerCase().includes(query) ||
						node.label.toLowerCase().includes(query) ||
						node.node.includes(query)),
			),
		}))
		.filter((group) => group.nodes.length > 0)

	return (
		<div className="flex flex-col gap-5">
			{!view.viewer.admin && (
				<Notice>
					{view.viewer.editable.includes(role.id) ? (
						<Trans>你只能授予自己拥有的权限，其余选项不可选</Trans>
					) : (
						<Trans>这个角色的权重不低于你，你只能查看</Trans>
					)}
				</Notice>
			)}
			<div className="flex flex-wrap items-center gap-2">
				<ScopeSelect
					categories={view.categories}
					value={categoryId}
					onChange={setCategoryId}
					counts={counts}
					className="w-40"
				/>
				<input
					type="search"
					value={filter}
					onChange={(event) => setFilter(event.currentTarget.value)}
					aria-label={t`筛选权限`}
					placeholder={t`筛选权限`}
					className="input min-w-0 flex-1 basis-40"
				/>
				<Check label={t`仅已设置`} checked={onlySet} onChange={setOnlySet} />
			</div>

			{groups.map((group) => (
				<section key={group.id}>
					<SectionLabel>{permissionGroupLabel(i18n, group)}</SectionLabel>
					<Rows>
						{group.nodes.map((node) => {
							const result = previewRole(model, role.id, node.node, categoryId)
							const locked = role.id === 'admin' && ADMIN_PROTECTED_NODES.has(node.node)
							const label = permissionNodeLabel(i18n, node)
							const description = permissionNodeDescription(i18n, node)
							return (
								<li key={node.node} className={ROW}>
									<div className="min-w-0 flex-1 basis-52" title={description || undefined}>
										<p className="flex min-w-0 items-baseline gap-2">
											<span className="text-ink-strong">{label}</span>
											<span className="text-ink-faint truncate font-mono text-micro">
												{node.node}
											</span>
										</p>
										<MetaList className="text-micro">
											<MetaItem tone="tertiary">
												<span className={result.value ? 'text-success' : undefined}>
													{result.value ? t`实际允许` : t`实际禁止`}
												</span>
											</MetaItem>
											<MetaItem tone="tertiary">{sourceText(i18n, result.source, names)}</MetaItem>
										</MetaList>
									</div>
									<Segmented
										name={`grant-${node.node}`}
										label={label}
										value={choiceOf(valueOf(node.node))}
										onChange={(next) => stage(node.node, valueOfChoice(next))}
										options={[
											{ id: 'inherit', label: t`继承`, disabled: !may(node.node, null) },
											{
												id: 'allow',
												label: t`允许`,
												tone: 'success',
												disabled: !may(node.node, true),
											},
											{
												id: 'deny',
												label: t`禁止`,
												tone: 'danger',
												disabled: locked || !may(node.node, false),
											},
										]}
									/>
								</li>
							)
						})}
					</Rows>
				</section>
			))}

			<Patterns
				view={view}
				role={role}
				categoryId={categoryId}
				draft={draft}
				may={may}
				stage={stage}
			/>
		</div>
	)
}

/** Wildcards (`thread.*`, `*`) and grants of nodes no running plugin declares. */
function Patterns({
	view,
	role,
	categoryId,
	draft,
	may,
	stage,
}: {
	view: AdminRolesDto
	role: AdminRoleDto
	categoryId: string | null
	draft: ReadonlyMap<string, GrantDraftItem>
	may: (node: string, value: boolean | null) => boolean
	stage: (node: string, value: boolean | null) => void
}) {
	const { t } = useLingui()
	const [pattern, setPattern] = useState('')
	const declared = new Set(view.groups.flatMap((group) => group.nodes.map((node) => node.node)))
	const others = new Map<string, boolean>()
	for (const grant of role.grants) {
		if (grant.categoryId === categoryId && !declared.has(grant.node)) {
			others.set(grant.node, grant.value)
		}
	}
	for (const item of draft.values()) {
		if (item.categoryId !== categoryId || declared.has(item.node)) continue
		if (item.value === null) others.delete(item.node)
		else others.set(item.node, item.value)
	}
	const typed = pattern.trim()
	const add = (value: boolean) => {
		stage(typed, value)
		setPattern('')
	}

	return (
		<section>
			<SectionLabel>
				<Trans>通配符</Trans>
			</SectionLabel>
			<div className="flex flex-col gap-2">
				{others.size > 0 && (
					<Rows>
						{[...others].map(([node, value]) => (
							<li key={node} className={ROW}>
								<span className="text-ink-strong min-w-0 flex-1 truncate font-mono">{node}</span>
								<Tag tone={value ? 'success' : 'danger'}>{value ? t`允许` : t`禁止`}</Tag>
								<Button
									size="sm"
									tone="ghost"
									isDisabled={!may(node, null)}
									onPress={() => stage(node, null)}
								>
									<Trans>移除</Trans>
								</Button>
							</li>
						))}
					</Rows>
				)}
				<div className="flex flex-wrap items-center gap-2">
					<input
						value={pattern}
						onChange={(event) => setPattern(event.currentTarget.value)}
						aria-label={t`通配符`}
						placeholder="thread.*"
						className="input w-48 font-mono"
					/>
					<Button
						size="sm"
						tone="secondary"
						isDisabled={typed === '' || !may(typed, true)}
						onPress={() => add(true)}
					>
						<Trans>允许</Trans>
					</Button>
					<Button
						size="sm"
						tone="secondary"
						isDisabled={
							typed === '' ||
							(role.id === 'admin' && ADMIN_PROTECTED_NODES.has(typed)) ||
							!may(typed, false)
						}
						onPress={() => add(false)}
					>
						<Trans>禁止</Trans>
					</Button>
				</div>
			</div>
		</section>
	)
}

import type { AdminRolesDto, AdminUserPermissionsDto } from '@pluxum/domain'
import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { useLocation } from 'react-router'

import type { Route } from './+types/admin-user'
import { ExpiryPicker, NodeSelect, ScopeSelect, Segmented } from '../components/admin/fields'
import { PermissionCheck } from '../components/admin/permission-check'
import { HeldRow, Rows } from '../components/admin/rows'
import { RoleDot } from '../components/forum/role-manager'
import { StageLink } from '../components/stage/stage'
import {
	Button,
	ConfirmDialog,
	Crumbs,
	FormError,
	MetaItem,
	MetaList,
	SectionLabel,
	Tag,
	NativeSelect,
	Notice,
} from '@pluxum/ui'
import {
	expiryIso,
	mayGrant,
	NO_EXPIRY,
	scopeName,
	useAdminChange,
	useAdminNames,
} from '../lib/admin'
import { isPlainObject } from '../lib/admin-p4'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { permissionNodeLabel } from '../lib/permission-labels'

export async function loader({ request, params }: Route.LoaderArgs) {
	const [held, view, profile] = await Promise.all([
		forumApi.adminUserPermissions(request, params.userId),
		forumApi.adminRoles(request),
		// The admin API has no single-account read; the public profile carries the name.
		forumApi.userProfile(request, params.userId),
	])
	return { held: orThrow(held), view: orThrow(view), user: orThrow(profile).user }
}

export default function AdminUserRoute({ loaderData, params }: Route.ComponentProps) {
	const { t } = useLingui()
	const { held, view, user } = loaderData
	// Back to the page of the list this was opened from.
	const { state } = useLocation()
	const listSearch =
		isPlainObject(state) && typeof state['list'] === 'string' && state['list'].startsWith('?')
			? state['list']
			: ''
	return (
		<div key={params.userId} className="flex flex-col gap-8">
			<div>
				<Crumbs
					items={[{ label: t`用户`, to: `/admin/users${listSearch}` }, { label: user.displayName }]}
				/>
				<div className="flex flex-wrap items-baseline gap-2">
					<h2 className="text-ink-strong text-heading font-bold">{user.displayName}</h2>
					<StageLink to={`/u/${user.handle}`} className="text-accent text-meta hover:underline">
						@{user.handle}
					</StageLink>
				</div>
			</div>
			{!held.manageable && (
				<Notice>
					<Trans>这个账号的权重不低于你，你只能查看它的角色和授权</Trans>
				</Notice>
			)}
			<Roles userId={user.id} held={held} view={view} />
			<Grants userId={user.id} held={held} view={view} />
			<section>
				<SectionLabel>
					<Trans>权限检查</Trans>
				</SectionLabel>
				<PermissionCheck view={view} userId={user.id} />
			</section>
		</div>
	)
}

type Props = Readonly<{ userId: string; held: AdminUserPermissionsDto; view: AdminRolesDto }>

/** Exported for tests. */
export function Roles({ userId, held, view }: Props) {
	const { t, i18n } = useLingui()
	const names = useAdminNames(view)
	const change = useAdminChange()
	const [roleId, setRoleId] = useState('')
	const [scope, setScope] = useState<string | null>(null)
	const [expiry, setExpiry] = useState(NO_EXPIRY)
	const [confirmAdmin, setConfirmAdmin] = useState(false)
	const expiresAt = expiryIso(expiry)
	const assignable = held.manageable ? view.viewer.assignable : []
	const path = (id: string) => `/users/${userId}/roles/${encodeURIComponent(id)}`

	const submitAdd = async () => {
		if (roleId === '' || expiresAt === undefined) return
		const result = await change.send('add', 'PUT', path(roleId), {
			categoryId: roleId === 'admin' ? null : scope,
			expiresAt,
		})
		if (result.ok) {
			setRoleId('')
			setExpiry(NO_EXPIRY)
			setConfirmAdmin(false)
		}
	}

	const add = async () => {
		if (roleId === 'admin') {
			setConfirmAdmin(true)
			return
		}
		await submitAdd()
	}

	return (
		<section>
			<SectionLabel>
				<Trans>角色</Trans>
			</SectionLabel>
			<div className="flex flex-col gap-3">
				<Rows empty={t`没有额外角色`}>
					{held.roles.map((entry) => {
						const name = names.role(entry.roleId)
						const query =
							entry.categoryId === null ? '' : `?categoryId=${encodeURIComponent(entry.categoryId)}`
						return (
							<HeldRow
								key={`${entry.roleId}|${entry.categoryId ?? ''}`}
								expiresAt={entry.expiresAt}
								question={t`撤销在「${scopeName(i18n, entry.categoryId, names)}」的角色「${name}」？`}
								removeLabel={t`撤销`}
								onRemove={
									held.manageable && view.viewer.editable.includes(entry.roleId)
										? () => change.sendOrThrow('remove', 'DELETE', `${path(entry.roleId)}${query}`)
										: undefined
								}
								onExpiry={
									assignable.includes(entry.roleId)
										? async (next) => {
												const result = await change.send('expiry', 'PUT', path(entry.roleId), {
													categoryId: entry.categoryId,
													expiresAt: next,
												})
												return result.ok
											}
										: undefined
								}
							>
								<RoleDot role={view.roles.find((role) => role.id === entry.roleId)} />
								<MetaList as="span">
									<MetaItem tone="primary">{name}</MetaItem>
									<MetaItem>{scopeName(i18n, entry.categoryId, names)}</MetaItem>
								</MetaList>
							</HeldRow>
						)
					})}
				</Rows>
				{assignable.length > 0 && (
					<div className="flex flex-wrap items-center gap-2">
						<NativeSelect
							aria-label={t`角色`}
							className="w-36"
							value={roleId}
							onChange={(event) => setRoleId(event.currentTarget.value)}
						>
							<option value="">{t`选择角色`}</option>
							{view.roles
								.filter((role) => assignable.includes(role.id))
								.map((role) => (
									<option key={role.id} value={role.id}>
										{names.role(role.id)}
									</option>
								))}
						</NativeSelect>
						{roleId !== 'admin' && (
							<ScopeSelect
								categories={view.categories}
								value={scope}
								onChange={setScope}
								className="w-36"
							/>
						)}
						<ExpiryPicker value={expiry} onChange={setExpiry} />
						<Button
							tone="primary"
							isPending={change.pending === 'add'}
							isDisabled={roleId === '' || expiresAt === undefined}
							onPress={() => void add()}
						>
							<Trans>授予</Trans>
						</Button>
					</div>
				)}
				<FormError message={change.error} />
			</div>
			<ConfirmDialog
				isOpen={confirmAdmin}
				onOpenChange={setConfirmAdmin}
				title={t`授予管理员角色？`}
				body={t`管理员拥有全站最高权限，可访问后台并管理所有用户、角色与插件。`}
				confirmLabel={t`确认授予`}
				confirmTone="danger"
				isPending={change.pending === 'add'}
				onConfirm={submitAdd}
			/>
		</section>
	)
}

const PATTERN = '*pattern'

/** Exported for tests. */
export function Grants({ userId, held, view }: Props) {
	const { t, i18n } = useLingui()
	const names = useAdminNames(view)
	const change = useAdminChange()
	const [choice, setChoice] = useState('')
	const [pattern, setPattern] = useState('')
	const [scope, setScope] = useState<string | null>(null)
	const [value, setValue] = useState<'allow' | 'deny'>('allow')
	const [expiry, setExpiry] = useState(NO_EXPIRY)
	const expiresAt = expiryIso(expiry)
	const node = choice === PATTERN ? pattern.trim() : choice
	const labels = new Map(
		view.groups.flatMap((group) =>
			group.nodes.map((item) => [item.node, permissionNodeLabel(i18n, item)] as const),
		),
	)
	const stored = held.grants.find((grant) => grant.node === node && grant.categoryId === scope)
	const mayAllow = node === '' || mayGrant(view.viewer, node, scope, true, stored?.value ?? null)
	const refused = value === 'allow' && !mayAllow
	const put = (body: unknown, key: string) =>
		change.send(key, 'PUT', `/admin/users/${userId}/grants`, body)

	const add = async () => {
		if (node === '' || expiresAt === undefined) return
		const result = await put(
			{ node, categoryId: scope, value: value === 'allow', expiresAt },
			'add',
		)
		if (result.ok) {
			setChoice('')
			setPattern('')
			setExpiry(NO_EXPIRY)
		}
	}

	return (
		<section>
			<SectionLabel>
				<Trans>单独授权</Trans>
			</SectionLabel>
			<div className="flex flex-col gap-3">
				<Rows empty={t`没有单独授权`}>
					{held.grants.map((grant) => {
						const name = labels.get(grant.node) ?? grant.node
						return (
							<HeldRow
								key={`${grant.node}|${grant.categoryId ?? ''}`}
								expiresAt={grant.expiresAt}
								question={t`移除「${name}」的单独授权？`}
								removeLabel={t`移除`}
								onRemove={
									held.manageable &&
									mayGrant(view.viewer, grant.node, grant.categoryId, null, grant.value)
										? async () => {
												const result = await put(
													{ node: grant.node, categoryId: grant.categoryId, value: null },
													'remove',
												)
												if (!result.ok) throw new Error(result.error)
											}
										: undefined
								}
							>
								<Tag tone={grant.value ? 'success' : 'danger'}>
									{grant.value ? t`允许` : t`禁止`}
								</Tag>
								<MetaList as="span">
									<MetaItem tone="primary">{name}</MetaItem>
									<MetaItem>{scopeName(i18n, grant.categoryId, names)}</MetaItem>
								</MetaList>
							</HeldRow>
						)
					})}
				</Rows>
				{held.manageable && (
					<div className="flex flex-wrap items-center gap-2">
						<NodeSelect
							groups={view.groups}
							value={choice}
							onChange={setChoice}
							categoryId={scope}
							className="w-48"
							extra={<option value={PATTERN}>{t`通配符…`}</option>}
						/>
						{choice === PATTERN && (
							<input
								value={pattern}
								onChange={(event) => setPattern(event.currentTarget.value)}
								aria-label={t`通配符`}
								placeholder="thread.*"
								className="input w-36 font-mono"
							/>
						)}
						<ScopeSelect
							categories={view.categories}
							value={scope}
							onChange={(nextScope) => {
								setScope(nextScope)
								if (nextScope !== null && choice !== '' && choice !== PATTERN) {
									const valid = view.groups.some((group) =>
										group.nodes.some((item) => item.node === choice && item.contextual),
									)
									if (!valid) setChoice('')
								}
							}}
							className="w-36"
						/>
						<Segmented
							name="user-grant"
							label={t`结果`}
							value={value}
							onChange={setValue}
							options={[
								{ id: 'allow', label: t`允许`, tone: 'success', disabled: !mayAllow },
								{ id: 'deny', label: t`禁止`, tone: 'danger' },
							]}
						/>
						<ExpiryPicker value={expiry} onChange={setExpiry} />
						<Button
							tone="primary"
							isPending={change.pending === 'add'}
							isDisabled={node === '' || expiresAt === undefined || refused}
							onPress={() => void add()}
						>
							<Trans>添加</Trans>
						</Button>
						{refused && (
							<p className="text-ink-weak basis-full text-meta">
								<Trans>你没有这项权限，只能把它设为禁止</Trans>
							</p>
						)}
					</div>
				)}
				<FormError message={change.error} />
			</div>
		</section>
	)
}

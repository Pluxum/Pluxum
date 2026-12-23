import type { AdminRoleMemberDto, AdminRolesDto } from '@pluxum/domain'
import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'

import {
	expiryIso,
	IMPLIED_ROLES,
	NO_EXPIRY,
	scopeName,
	useAdminChange,
	useRoleName,
} from '../../lib/admin'
import { formatDateTime } from '../../lib/format'
import { useTimeZone } from '../../lib/timezone'
import { StageLink } from '../stage/stage'
import { Button, ConfirmDialog, FormError, MetaItem, MetaList, NativeSelect } from '@pluxum/ui'
import { ExpiryPicker, ScopeSelect, UserPicker, type PickedUser } from './fields'
import { HeldRow, Rows } from './rows'

type Member = AdminRoleMemberDto & Readonly<{ roleId: string }>

const rolePath = (userId: string, roleId: string) =>
	`/users/${userId}/roles/${encodeURIComponent(roleId)}`

/**
 * Who holds roles, and adding someone: the members of one role (`roleId`), or the role holders
 * inside one category (`categoryId`).
 */
export function Members({
	members,
	roles,
	categories,
	roleId,
	categoryId,
}: {
	members: readonly Member[]
	roles: AdminRolesDto['roles']
	categories: AdminRolesDto['categories']
	roleId?: string
	categoryId?: string
}) {
	const { t, i18n } = useLingui()
	const timeZone = useTimeZone()
	const roleName = useRoleName()
	const change = useAdminChange()
	const [user, setUser] = useState<PickedUser | null>(null)
	const [chosenRole, setChosenRole] = useState('')
	const [scope, setScope] = useState<string | null>(null)
	const [expiry, setExpiry] = useState(NO_EXPIRY)
	const [confirmOverwrite, setConfirmOverwrite] = useState(false)
	const names = {
		role: roleName,
		category: (id: string) => categories.find((item) => item.id === id)?.name ?? id,
	}
	const role = roleId ?? chosenRole
	// Administrators are never scoped to one category.
	const scopable = categoryId === undefined && role !== 'admin'
	const targetScope = categoryId ?? (scopable ? scope : null)
	const expiresAt = expiryIso(expiry)
	const existingMember =
		user !== null && role !== ''
			? members.find(
					(m) => m.userId === user.id && m.roleId === role && m.categoryId === targetScope,
				)
			: undefined

	const existingUntil =
		existingMember?.expiresAt == null
			? t`永久`
			: t`到 ${formatDateTime(existingMember.expiresAt, i18n.locale, timeZone)}`

	const submitAdd = async () => {
		if (user === null || role === '' || expiresAt === undefined) return
		const result = await change.send('add', 'PUT', rolePath(user.id, role), {
			categoryId: targetScope,
			expiresAt,
		})
		if (result.ok) {
			setUser(null)
			setExpiry(NO_EXPIRY)
			setConfirmOverwrite(false)
		}
	}

	const add = async () => {
		if (existingMember !== undefined) {
			setConfirmOverwrite(true)
			return
		}
		await submitAdd()
	}

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<UserPicker picked={user} onPick={setUser} className="w-56" />
				{roleId === undefined && (
					<NativeSelect
						aria-label={t`角色`}
						className="w-36"
						value={chosenRole}
						onChange={(event) => setChosenRole(event.currentTarget.value)}
					>
						<option value="">{t`选择角色`}</option>
						{roles
							.filter((item) => !IMPLIED_ROLES.has(item.id) && item.id !== 'admin')
							.map((item) => (
								<option key={item.id} value={item.id}>
									{roleName(item.id)}
								</option>
							))}
					</NativeSelect>
				)}
				{scopable && (
					<ScopeSelect categories={categories} value={scope} onChange={setScope} className="w-36" />
				)}
				<ExpiryPicker value={expiry} onChange={setExpiry} />
				<Button
					tone="primary"
					isPending={change.pending === 'add'}
					isDisabled={user === null || role === '' || expiresAt === undefined}
					onPress={() => void add()}
				>
					<Trans>添加</Trans>
				</Button>
			</div>
			<FormError message={change.error} />
			<Rows empty={t`暂无成员`}>
				{members.map((member) => {
					const name = member.displayName
					const query =
						member.categoryId === null ? '' : `?categoryId=${encodeURIComponent(member.categoryId)}`
					return (
						<HeldRow
							key={`${member.userId}|${member.roleId}|${member.categoryId ?? ''}`}
							expiresAt={member.expiresAt}
							question={t`撤销「${name}」在「${scopeName(i18n, member.categoryId, names)}」的「${roleName(member.roleId)}」？`}
							removeLabel={t`撤销`}
							onRemove={() =>
								change.sendOrThrow(
									'remove',
									'DELETE',
									`${rolePath(member.userId, member.roleId)}${query}`,
								)
							}
							onExpiry={async (next) => {
								const result = await change.send(
									'expiry',
									'PUT',
									rolePath(member.userId, member.roleId),
									{ categoryId: member.categoryId, expiresAt: next },
								)
								return result.ok
							}}
						>
							<MetaList as="span">
								<MetaItem tone="primary">
									<StageLink to={`/admin/users/${member.userId}`} className="hover:underline">
										{name}
									</StageLink>
								</MetaItem>
								<MetaItem tone="tertiary">@{member.handle}</MetaItem>
								{roleId === undefined && <MetaItem>{roleName(member.roleId)}</MetaItem>}
								{categoryId === undefined && (
									<MetaItem>{scopeName(i18n, member.categoryId, names)}</MetaItem>
								)}
							</MetaList>
						</HeldRow>
					)
				})}
			</Rows>
			<ConfirmDialog
				isOpen={confirmOverwrite && user !== null && existingMember !== undefined}
				onOpenChange={setConfirmOverwrite}
				title={t`覆盖现有任期？`}
				body={
					user && existingMember
						? t`${user.displayName} 已持有「${roleName(role)}」（${existingUntil}），继续将更新为新设期限。`
						: undefined
				}
				confirmLabel={t`确认更新`}
				isPending={change.pending === 'add'}
				onConfirm={submitAdd}
			/>
		</div>
	)
}

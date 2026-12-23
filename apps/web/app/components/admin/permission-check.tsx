import type {
	AdminPermissionCheckDto,
	AdminPermissionCheckTarget,
	AdminRolesDto,
} from '@pluxum/domain'
import { Trans, useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { scopeName, sourceText, tierName, useRoleName } from '../../lib/admin'
import { apiErrorTextOfBody } from '@pluxum/ui'
import { Button, FormError, Panel, Tag, NativeSelect } from '@pluxum/ui'
import { NodeSelect, ScopeSelect, Segmented, UserPicker, type PickedUser } from './fields'

/** What a guest, an account or a role may do, and which grant decides it. */
export function PermissionCheck({
	view,
	userId,
}: {
	view: AdminRolesDto
	/** Checks this account only. */
	userId?: string
}) {
	const { t, i18n } = useLingui()
	const roleName = useRoleName()
	const [kind, setKind] = useState<AdminPermissionCheckTarget['kind']>('guest')
	const [user, setUser] = useState<PickedUser | null>(null)
	const [roleId, setRoleId] = useState('member')
	const [node, setNode] = useState('category.view')
	const [categoryId, setCategoryId] = useState<string | null>(null)

	const names = {
		role: roleName,
		category: (id: string) => view.categories.find((item) => item.id === id)?.name ?? id,
	}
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

	const check = useMutation({
		mutationFn: async (
			input: Readonly<{
				target: AdminPermissionCheckTarget
				node: string
				categoryId: string | null
			}>,
		) => {
			const response = await fetch('/api/forum/admin/permissions/check', {
				method: 'POST',
				headers: { accept: 'application/json', 'content-type': 'application/json' },
				body: JSON.stringify(input),
			})
			const body: unknown = await response.json().catch(() => null)
			if (!response.ok) throw new Error(apiErrorTextOfBody(i18n, body) ?? t`检查失败`)
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the admin API's own DTO
			return body as AdminPermissionCheckDto
		},
	})
	const clear = () => check.reset()
	const result = check.data

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				{userId === undefined && (
					<>
						<Segmented
							name="check-target"
							label={t`检查对象`}
							value={kind}
							onChange={(next) => {
								setKind(next)
								clear()
							}}
							options={[
								{ id: 'guest', label: t`游客` },
								{ id: 'user', label: t`用户` },
								{ id: 'role', label: t`角色` },
							]}
						/>
						{kind === 'user' && (
							<UserPicker
								picked={user}
								onPick={(next) => {
									setUser(next)
									clear()
								}}
								className="w-56"
							/>
						)}
						{kind === 'role' && (
							<NativeSelect
								aria-label={t`角色`}
								className="w-36"
								value={roleId}
								onChange={(event) => {
									setRoleId(event.currentTarget.value)
									clear()
								}}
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
				<NodeSelect
					groups={view.groups}
					value={node}
					categoryId={categoryId}
					onChange={(next) => {
						setNode(next)
						clear()
					}}
					className="w-48"
				/>
				<ScopeSelect
					categories={view.categories}
					value={categoryId}
					onChange={(next) => {
						setCategoryId(next)
						if (next !== null && node !== '') {
							const valid = view.groups.some((group) =>
								group.nodes.some((item) => item.node === node && item.contextual),
							)
							if (!valid) setNode('')
						}
						clear()
					}}
					className="w-36"
				/>
				<Button
					tone="primary"
					isPending={check.isPending}
					isDisabled={target === null || node === ''}
					onPress={() => {
						if (target !== null) check.mutate({ target, node, categoryId })
					}}
				>
					<Trans>检查</Trans>
				</Button>
			</div>
			<FormError message={check.error?.message} />
			{result !== undefined && (
				<Panel className="flex flex-col">
					<div role="status" className="flex flex-wrap items-center gap-2 px-3 py-2.5">
						<Tag tone={result.allowed ? 'success' : 'danger'}>
							{result.allowed ? t`允许` : t`拒绝`}
						</Tag>
						<span className="text-ink">{sourceText(i18n, result.resolution.source, names)}</span>
						{result.allowed !== result.resolution.value && (
							<span className="text-ink-weak text-meta">
								<Trans>被策略改写</Trans>
							</span>
						)}
					</div>
					{(result.resolution.trace?.length ?? 0) > 0 && (
						<div className="border-line-soft overflow-x-auto border-t">
							<table className="w-full text-left text-meta">
								<thead className="text-ink-faint">
									<tr>
										<th className="px-3 py-1.5 font-normal">{t`层级`}</th>
										<th className="px-3 py-1.5 font-normal">{t`角色`}</th>
										<th className="px-3 py-1.5 font-normal">{t`范围`}</th>
										<th className="px-3 py-1.5 font-normal">{t`节点`}</th>
										<th className="px-3 py-1.5 font-normal">{t`结果`}</th>
									</tr>
								</thead>
								<tbody>
									{result.resolution.trace?.map((step) => (
										<tr
											key={`${step.tier}|${step.roleId ?? ''}|${String(step.scoped)}|${step.categoryId ?? ''}|${step.pattern ?? ''}`}
											className={`border-line-soft border-t ${step.decided ? 'text-ink-strong font-bold' : 'text-ink-weak'}`}
										>
											<td className="px-3 py-1.5">{tierName(i18n, step)}</td>
											<td className="px-3 py-1.5">
												{step.roleId === undefined ? '' : roleName(step.roleId)}
											</td>
											<td className="px-3 py-1.5">{scopeName(i18n, step.categoryId, names)}</td>
											<td className="px-3 py-1.5 font-mono">{step.pattern ?? ''}</td>
											<td className="px-3 py-1.5">{step.value ? t`允许` : t`禁止`}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</Panel>
			)}
		</div>
	)
}

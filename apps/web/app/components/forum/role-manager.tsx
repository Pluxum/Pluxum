import type { RoleDto, UserRolesDto } from '@pluxum/domain'
import { Trans, useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import { getForumJson } from '../../lib/query'
import { roleLabel } from '../../lib/roles'
import type { loader as stageLoader } from '../../routes/forum-stage'
import { Button, IconButton } from '../ui/button'
import { FormError, Panel, SectionLabel, Timestamp } from '../ui/display'
import { NativeSelect } from '../ui/field'

/** How long a role given here lasts; 0 for good. */
const DURATIONS_DAYS = [0, 1, 7, 30, 90] as const
const DAY_MS = 86_400_000

/** A role's colour as a dot beside its name; nothing for the default colour. */
export function RoleDot({ role }: { role: RoleDto | undefined }) {
	if (!role?.color) return null
	return (
		<span
			aria-hidden
			className="inline-block size-1.5 shrink-0 rounded-full"
			style={{ backgroundColor: role.color }}
		/>
	)
}

/**
 * On a profile, for someone who may manage roles: the account's assigned roles, each with when it
 * lapses, and a way to give one for good or for a while. The server decides what may be given
 * (only roles below the viewer's own, to accounts below them).
 */
export function RoleManager({ userId, roles }: { userId: string; roles: readonly RoleDto[] }) {
	const { t, i18n } = useLingui()
	const queryClient = useQueryClient()
	const revalidator = useRevalidator()
	const categories = useRouteLoaderData<typeof stageLoader>('routes/forum-stage')?.categories ?? []
	const key = ['user-roles', userId] as const
	const held = useQuery({
		queryKey: key,
		queryFn: ({ signal }) => getForumJson<UserRolesDto>(`/users/${userId}/roles`, signal),
	})
	const [roleId, setRoleId] = useState('')
	const [days, setDays] = useState<number>(0)
	const [error, setError] = useState<string | undefined>(undefined)

	const change = useMutation({
		mutationFn: async (
			input: Readonly<{
				roleId: string
				categoryId: string | null
				grant: boolean
				days: number
			}>,
		) => {
			const query =
				!input.grant && input.categoryId !== null
					? `?categoryId=${encodeURIComponent(input.categoryId)}`
					: ''
			const path = `/api/forum/users/${userId}/roles/${encodeURIComponent(input.roleId)}${query}`
			const response = await fetch(path, {
				method: input.grant ? 'PUT' : 'DELETE',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				...(input.grant
					? {
							body: JSON.stringify({
								categoryId: input.categoryId,
								expiresAt:
									input.days === 0
										? null
										: new Date(Date.now() + input.days * DAY_MS).toISOString(),
							}),
						}
					: {}),
			})
			if (response.ok) return
			const body: unknown = await response.json().catch(() => null)
			throw new Error(apiErrorTextOfBody(i18n, body) ?? t`操作没有成功，请稍后再试`)
		},
		onMutate: () => setError(undefined),
		onError: (failure) => setError(failure.message),
		onSuccess: async () => {
			setRoleId('')
			await queryClient.invalidateQueries({ queryKey: key })
			// The profile's badges come from the page itself.
			await revalidator.revalidate()
		},
	})

	if (held.status !== 'success') return null
	if (!held.data.canManage && held.data.roles.length === 0) return null
	const byId = new Map(roles.map((role) => [role.id, role]))
	const categoryNames = new Map(categories.map((category) => [category.id, category.name]))
	const givable = held.data.canManage ? held.data.assignable : []
	const assignable = new Set(givable.map((role) => role.id))
	const durationLabel = (count: number) => (count === 0 ? t`永久` : t`${count} 天`)

	return (
		<section aria-labelledby="role-manager-heading">
			<SectionLabel>
				<span id="role-manager-heading">
					<Trans>角色</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-3 p-4">
				{held.data.roles.length === 0 ? (
					<p className="text-ink-weak text-meta">
						<Trans>没有额外的角色。</Trans>
					</p>
				) : (
					<ul className="flex flex-col gap-2">
						{held.data.roles.map((entry) => {
							const catName =
								entry.categoryId === null
									? null
									: (categoryNames.get(entry.categoryId) ?? entry.categoryId)
							return (
								<li
									key={`${entry.roleId}|${entry.categoryId ?? ''}`}
									className="flex items-center gap-2 text-ui"
								>
									<RoleDot role={byId.get(entry.roleId)} />
									<span className="text-ink-strong">
										{roleLabel(i18n, entry.roleId, roles)}
										{catName !== null ? ` · ${catName}` : ''}
									</span>
									<span className="text-ink-weak text-meta">
										{entry.expiresAt === null ? (
											<Trans>永久</Trans>
										) : (
											<>
												<Trans>到期</Trans> <Timestamp iso={entry.expiresAt} />
											</>
										)}
									</span>
									{held.data.canManage && assignable.has(entry.roleId) && (
										<IconButton
											className="ml-auto"
											size="sm"
											label={t`撤销角色`}
											isDisabled={change.isPending}
											onPress={() =>
												change.mutate({
													roleId: entry.roleId,
													categoryId: entry.categoryId,
													grant: false,
													days: 0,
												})
											}
										>
											<X aria-hidden />
										</IconButton>
									)}
								</li>
							)
						})}
					</ul>
				)}
				{givable.length > 0 && (
					<div className="flex flex-wrap items-center gap-2">
						<NativeSelect
							aria-label={t`要授予的角色`}
							className="min-w-36"
							value={roleId}
							onChange={(event) => setRoleId(event.currentTarget.value)}
						>
							<option value="">{t`选择角色`}</option>
							{givable.map((role) => (
								<option key={role.id} value={role.id}>
									{roleLabel(i18n, role.id, roles)}
								</option>
							))}
						</NativeSelect>
						<NativeSelect
							aria-label={t`期限`}
							className="w-28"
							value={String(days)}
							onChange={(event) => setDays(Number(event.currentTarget.value))}
						>
							{DURATIONS_DAYS.map((count) => (
								<option key={count} value={count}>
									{durationLabel(count)}
								</option>
							))}
						</NativeSelect>
						<Button
							size="sm"
							tone="primary"
							isDisabled={roleId === '' || change.isPending}
							onPress={() => change.mutate({ roleId, categoryId: null, grant: true, days })}
						>
							<Trans>授予</Trans>
						</Button>
					</div>
				)}
				<FormError message={error} />
			</Panel>
		</section>
	)
}

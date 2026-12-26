import { localizedCategory, type RoleDto, type UserRolesDto } from '@pluxum/domain'
import type { ReplaceableComponentProps } from '@pluxum/sdk/web'
import { Trans, useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'
import { apiErrorTextOfBody } from '@pluxum/ui'
import { getForumJson } from '@pluxum/ui'
import { Replaceable } from '../../lib/replaceable'
import { roleLabel } from '../../lib/roles'
import type { loader as stageLoader } from '../../routes/forum-stage'
import {
	Button,
	IconButton,
	FormError,
	MetaItem,
	MetaList,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
	NativeSelect,
	ConfirmDialog,
} from '@pluxum/ui'

/** How long a role given here lasts; 0 for good. */
const DURATIONS_DAYS = [0, 1, 7, 30, 90] as const
const DAY_MS = 86_400_000

/** A role's colour as a dot beside its name; nothing for the default colour. */
export function RoleDot({ role }: { role: Pick<RoleDto, 'color'> | undefined }) {
	if (!role?.color) return null
	return (
		<span
			aria-hidden
			className="inline-block size-1.5 shrink-0 rounded-full"
			style={{ backgroundColor: role.color }}
		/>
	)
}

function BuiltInUserBadge({ role, label }: ReplaceableComponentProps['UserBadge']) {
	return (
		<Tag tone="accent">
			<RoleDot role={role} />
			{label}
		</Tag>
	)
}

/** A role held by a member, as a badge beside their name. An extension may replace it (`UserBadge`). */
export const UserBadge = Replaceable('UserBadge', BuiltInUserBadge)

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
	const [categoryId, setCategoryId] = useState('')
	const [days, setDays] = useState<number>(0)
	const [error, setError] = useState<string | undefined>(undefined)
	const [revoking, setRevoking] = useState<Readonly<{
		roleId: string
		roleLabel: string
		categoryId: string | null
		catName: string | null
	}> | null>(null)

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
			setCategoryId('')
			setRevoking(null)
			await queryClient.invalidateQueries({ queryKey: key })
			// The profile's badges come from the page itself.
			await revalidator.revalidate()
		},
	})

	if (held.isPending) {
		return (
			<p className="text-ink-weak px-1 py-2 text-meta">
				<Trans>正在加载角色信息…</Trans>
			</p>
		)
	}
	if (held.isError) {
		return (
			<div className="flex flex-col gap-2">
				<FormError message={t`角色信息加载失败`} />
				<Button
					size="sm"
					tone="secondary"
					className="self-start"
					onPress={() => void held.refetch()}
				>
					<Trans>重试</Trans>
				</Button>
			</div>
		)
	}
	if (!held.data || (!held.data.canManage && held.data.roles.length === 0)) return null
	const byId = new Map(roles.map((role) => [role.id, role]))
	const categoryNames = new Map(
		categories.map((category) => [category.id, localizedCategory(category, i18n.locale).name]),
	)
	const givable = held.data.canManage ? held.data.assignable : []
	const assignable = new Set(givable.map((role) => role.id))
	const durationLabel = (count: number) => (count === 0 ? t`永久` : t`${count} 天`)
	const revokingName = revoking
		? revoking.catName !== null
			? `${revoking.roleLabel}（${revoking.catName}）`
			: revoking.roleLabel
		: ''

	return (
		<section aria-labelledby="role-manager-heading">
			<SectionLabel>
				<span id="role-manager-heading">
					<Trans>角色</Trans>
				</span>
			</SectionLabel>
			<Panel className="border-line flex flex-col gap-3 border p-4">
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
							const nameText = roleLabel(i18n, entry.roleId, roles)
							const revokeTitle =
								catName !== null ? t`撤销角色 ${nameText}（${catName}）` : t`撤销角色 ${nameText}`
							return (
								<li
									key={`${entry.roleId}|${entry.categoryId ?? ''}`}
									className="flex items-center gap-2 text-ui"
								>
									<RoleDot role={byId.get(entry.roleId)} />
									<MetaList as="span">
										<MetaItem tone="primary">{nameText}</MetaItem>
										{catName !== null && <MetaItem>{catName}</MetaItem>}
									</MetaList>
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
											label={revokeTitle}
											isPending={
												change.isPending &&
												change.variables !== undefined &&
												!change.variables.grant &&
												change.variables.roleId === entry.roleId &&
												change.variables.categoryId === entry.categoryId
											}
											isDisabled={change.isPending}
											onPress={() =>
												setRevoking({
													roleId: entry.roleId,
													roleLabel: nameText,
													categoryId: entry.categoryId,
													catName,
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
							onChange={(event) => {
								const next = event.currentTarget.value
								setRoleId(next)
								if (next === 'admin') setCategoryId('')
							}}
						>
							<option value="">{t`选择角色`}</option>
							{givable.map((role) => (
								<option key={role.id} value={role.id}>
									{roleLabel(i18n, role.id, roles)}
								</option>
							))}
						</NativeSelect>
						{roleId !== 'admin' && categories.length > 0 && (
							<NativeSelect
								aria-label={t`作用版块`}
								className="min-w-32"
								value={categoryId}
								onChange={(event) => setCategoryId(event.currentTarget.value)}
							>
								<option value="">{t`全站`}</option>
								{categories
									.filter((cat) => cat.kind !== 'stream')
									.map((cat) => (
										<option key={cat.id} value={cat.id}>
											{cat.name}
										</option>
									))}
							</NativeSelect>
						)}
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
							isPending={change.isPending && change.variables.grant}
							isDisabled={roleId === '' || change.isPending}
							onPress={() =>
								change.mutate({
									roleId,
									categoryId: categoryId === '' || roleId === 'admin' ? null : categoryId,
									grant: true,
									days,
								})
							}
						>
							<Trans>授予</Trans>
						</Button>
					</div>
				)}
				<FormError message={error} />
			</Panel>
			<ConfirmDialog
				isOpen={revoking !== null}
				onOpenChange={(open) => {
					if (!open && !change.isPending) setRevoking(null)
				}}
				title={t`撤销角色「${revokingName}」？`}
				body={t`撤销后该用户将立即失去此角色对应的权限。`}
				confirmLabel={t`确认撤销`}
				isPending={change.isPending}
				error={error}
				onConfirm={async () => {
					if (revoking === null) return
					await change.mutateAsync({
						roleId: revoking.roleId,
						categoryId: revoking.categoryId,
						grant: false,
						days: 0,
					})
				}}
			/>
		</section>
	)
}

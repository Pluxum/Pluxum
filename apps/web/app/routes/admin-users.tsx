import { Trans, useLingui } from '@lingui/react/macro'
import { Form, useLocation, useNavigation, useRouteLoaderData } from 'react-router'

import type { Route } from './+types/admin-users'
import type { loader as stageLoader } from './forum-stage'
import { ROW, Rows } from '../components/admin/rows'
import { RoleDot } from '../components/forum/role-manager'
import { UserAvatar } from '../components/forum/user-avatar'
import { StageLink } from '../components/stage/stage'
import { Button, Tag, Timestamp, NativeSelect, Pager } from '@pluxum/ui'
import { IMPLIED_ROLES, useRoleName } from '../lib/admin'
import { forumApi, orThrow, pageParam } from '../lib/forum-api.server'
import type { loader as rootLoader } from '../root'

export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const filter = {
		query: url.searchParams.get('q')?.trim() ?? '',
		roleId: url.searchParams.get('role') ?? '',
		page: pageParam(request),
	}
	return { ...filter, users: orThrow(await forumApi.adminUsers(request, filter)) }
}

export default function AdminUsersRoute({ loaderData }: Route.ComponentProps) {
	const { t } = useLingui()
	const { users, query, roleId } = loaderData
	const { search } = useLocation()
	const roleName = useRoleName()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const canManageRoles = viewer?.permissions.includes('roles.manage') === true
	const roles = useRouteLoaderData<typeof rootLoader>('root')?.meta?.roleList ?? []
	const categories = useRouteLoaderData<typeof stageLoader>('routes/forum-stage')?.categories ?? []
	const searching = useNavigation().location?.pathname === '/admin/users'
	const total = users.total
	const byId = new Map(roles.map((role) => [role.id, role]))

	return (
		<>
			<Form method="get" role="search" className="mb-3 flex flex-wrap items-center gap-2">
				<input
					key={`q:${query}`}
					type="search"
					name="q"
					defaultValue={query}
					maxLength={64}
					aria-label={t`搜索用户`}
					placeholder={t`搜索用户`}
					className="input min-w-0 flex-1 basis-48"
				/>
				<NativeSelect
					key={`role:${roleId}`}
					name="role"
					defaultValue={roleId}
					aria-label={t`按角色筛选`}
					className="w-36"
					onChange={(event) => event.currentTarget.form?.requestSubmit()}
				>
					<option value="">{t`全部角色`}</option>
					{roles
						.filter((role) => !IMPLIED_ROLES.has(role.id))
						.map((role) => (
							<option key={role.id} value={role.id}>
								{roleName(role.id)}
							</option>
						))}
				</NativeSelect>
				<Button type="submit" tone="secondary" isPending={searching}>
					<Trans>搜索</Trans>
				</Button>
				<span className="text-ink-faint ml-auto text-meta tabular-nums">{t`${total} 人`}</span>
			</Form>
			<Rows empty={t`没有找到用户`}>
				{users.items.map((user) => {
					const rowContent = (
						<>
							<UserAvatar user={user} />
							<span className="min-w-0 flex-1 basis-40">
								<span className="text-ink-strong block truncate font-bold">{user.displayName}</span>
								<span className="text-ink-faint block truncate text-micro">@{user.handle}</span>
							</span>
							<span className="flex flex-wrap items-center gap-1.5">
								{user.roles
									.filter((id) => !IMPLIED_ROLES.has(id))
									.map((id) => (
										<Tag key={id}>
											<RoleDot role={byId.get(id)} />
											{roleName(id)}
										</Tag>
									))}
								{user.scopedRoles.map((entry) => {
									const category = categories.find((item) => item.id === entry.categoryId)?.name
									return (
										<Tag key={`${entry.roleId}|${entry.categoryId}`}>
											<RoleDot role={byId.get(entry.roleId)} />
											{roleName(entry.roleId)}
											<span className="text-ink-faint ml-1">{category}</span>
										</Tag>
									)
								})}
							</span>
							<Timestamp
								iso={user.createdAt}
								className="text-ink-faint w-20 text-right text-micro"
							/>
						</>
					)
					return (
						<li key={user.id}>
							{canManageRoles ? (
								<StageLink
									to={`/admin/users/${user.id}`}
									// The list to come back to, with its search and page.
									state={{ list: search }}
									className={`${ROW} hover:bg-hover`}
								>
									{rowContent}
								</StageLink>
							) : (
								<div className={ROW}>{rowContent}</div>
							)}
						</li>
					)
				})}
			</Rows>
			<Pager page={users.page} pageSize={users.pageSize} total={users.total} />
		</>
	)
}

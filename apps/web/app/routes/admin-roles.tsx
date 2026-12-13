import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'

import type { Route } from './+types/admin-roles'
import { RoleForm } from '../components/admin/role-form'
import { ROW, Rows } from '../components/admin/rows'
import { RoleDot } from '../components/forum/role-manager'
import { StageLink, useStageNavigate } from '../components/stage/stage'
import { Button } from '../components/ui/button'
import { MetaItem, MetaList, SectionLabel } from '../components/ui/display'
import { IMPLIED_ROLES, useRoleName } from '../lib/admin'
import { forumApi, orThrow } from '../lib/forum-api.server'

export async function loader({ request }: Route.LoaderArgs) {
	return { view: orThrow(await forumApi.adminRoles(request)) }
}

export default function AdminRolesRoute({ loaderData }: Route.ComponentProps) {
	const { t } = useLingui()
	const { view } = loaderData
	const roleName = useRoleName()
	const navigate = useStageNavigate()
	const [creating, setCreating] = useState(false)

	return (
		<section>
			<SectionLabel
				actions={
					<Button size="sm" tone="secondary" onPress={() => setCreating(true)}>
						<Trans>新建角色</Trans>
					</Button>
				}
			>
				<Trans>角色</Trans>
			</SectionLabel>
			{creating && (
				<div className="bg-panel mb-3 rounded-[2px] p-3">
					<RoleForm
						view={view}
						onCancel={() => setCreating(false)}
						onSaved={(id) => void navigate(`/admin/roles/${id}`)}
					/>
				</div>
			)}
			<Rows>
				{view.roles.map((role) => {
					const weight = role.weight
					const members = role.memberCount
					const grants = role.grants.length
					return (
						<li key={role.id}>
							<StageLink to={`/admin/roles/${role.id}`} className={`${ROW} hover:bg-hover`}>
								<span className="flex min-w-0 flex-1 basis-48 items-center gap-2">
									<RoleDot role={role} />
									<span className="text-ink-strong truncate font-bold">{roleName(role.id)}</span>
									<span className="text-ink-faint truncate font-mono text-micro">{role.id}</span>
								</span>
								<MetaList as="span">
									<MetaItem tone="tertiary">{t`权重 ${weight}`}</MetaItem>
									{!IMPLIED_ROLES.has(role.id) && (
										<MetaItem tone="tertiary">{t`${members} 人`}</MetaItem>
									)}
									<MetaItem tone="tertiary">{t`${grants} 项设置`}</MetaItem>
								</MetaList>
							</StageLink>
						</li>
					)
				})}
			</Rows>
		</section>
	)
}

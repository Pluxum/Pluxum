import type { AdminRolesDto } from '@pluxum/domain'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { data } from 'react-router'

import type { Route } from './+types/admin-category'
import { choiceOf, Check, valueOfChoice, type GrantChoice } from '../components/admin/fields'
import { Members } from '../components/admin/members'
import { SaveBar } from '../components/admin/save-bar'
import { Button } from '../components/ui/button'
import { Crumbs, Panel, SectionLabel } from '../components/ui/display'
import { NativeSelect } from '../components/ui/field'
import {
	ADMIN_PROTECTED_NODES,
	compileAdminModel,
	draftBody,
	draftedGrant,
	previewRole,
	stageGrant,
	useAdminChange,
	useRoleName,
	type GrantDraftItem,
} from '../lib/admin'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { i18nFromRequest } from '../lib/i18n.server'
import { t as tm } from '@lingui/core/macro'

export async function loader({ request, params }: Route.LoaderArgs) {
	const [roles, members] = await Promise.all([
		forumApi.adminRoles(request),
		forumApi.adminCategoryMembers(request, params.categoryId),
	])
	const view = orThrow(roles)
	const category = view.categories.find((item) => item.id === params.categoryId)
	if (category === undefined) {
		throw data(tm(await i18nFromRequest(request))`版块不存在`, { status: 404 })
	}
	return { view, category, members: orThrow(members) }
}

export default function AdminCategoryRoute({ loaderData, params }: Route.ComponentProps) {
	const { t } = useLingui()
	const { view, category, members } = loaderData
	return (
		<div className="flex flex-col gap-8">
			<div>
				<Crumbs items={[{ label: t`站点`, to: '/admin/site' }, { label: category.name }]} />
				<Matrix key={params.categoryId} view={view} categoryId={category.id} />
			</div>
			<section>
				<SectionLabel>
					<Trans>分区成员</Trans>
				</SectionLabel>
				<Members
					key={params.categoryId}
					members={members}
					roles={view.roles}
					categories={view.categories}
					categoryId={category.id}
				/>
			</section>
		</div>
	)
}

/** The nodes that decide who sees a category and writes in it; the rest hide behind a switch. */
const MAIN_NODES = [
	'category.view',
	'thread.create',
	'post.create',
	'thread.moderate',
	'post.react',
] as const

type Preset = Readonly<{
	id: string
	label: MessageDescriptor
	/** Role, node, value; applied over a cleared view, thread and reply row. */
	grants: ReadonlyArray<readonly [string, (typeof MAIN_NODES)[number], boolean]>
}>

/** Who may only start topics and reply in a category kept for `role` and above. */
const writersFrom = (role: string) =>
	[
		['member', 'thread.create', false],
		['member', 'post.create', false],
		[role, 'thread.create', true],
		[role, 'post.create', true],
	] as const

const PRESETS: readonly Preset[] = [
	{ id: 'public', label: msg`公开`, grants: [] },
	{ id: 'login', label: msg`仅登录可见`, grants: [['guest', 'category.view', false]] },
	{
		id: 'announce',
		label: msg`公告`,
		grants: [
			['member', 'thread.create', false],
			['admin', 'thread.create', true],
		],
	},
	{ id: 'readonly', label: msg`只读`, grants: writersFrom('admin') },
	{
		id: 'staff',
		label: msg`版务`,
		grants: [
			['guest', 'category.view', false],
			['member', 'category.view', false],
			['moderator', 'category.view', true],
			...writersFrom('moderator'),
		],
	},
	{
		id: 'admin',
		label: msg`仅管理员`,
		grants: [
			['guest', 'category.view', false],
			['member', 'category.view', false],
			['admin', 'category.view', true],
			...writersFrom('admin'),
		],
	},
]

/** Each role's grants inside one category, one column per role. */
function Matrix({ view, categoryId }: { view: AdminRolesDto; categoryId: string }) {
	const { t, i18n } = useLingui()
	const roleName = useRoleName()
	const change = useAdminChange()
	const [draft, setDraft] = useState<Map<string, GrantDraftItem>>(() => new Map())
	const [all, setAll] = useState(false)
	const model = compileAdminModel(view, draft)
	// Weakest first, the way access widens.
	const roles = view.roles.toSorted((a, b) => a.weight - b.weight)
	const contextual = view.groups.flatMap((group) => group.nodes.filter((node) => node.contextual))
	const nodes = all
		? contextual
		: MAIN_NODES.flatMap((main) => contextual.filter((node) => node.node === main))

	const stage = (
		next: Map<string, GrantDraftItem>,
		roleId: string,
		node: string,
		value: boolean | null,
	) => stageGrant(view, next, { roleId, node, categoryId, value })

	const apply = (preset: Preset) => {
		const next = new Map(draft)
		for (const role of roles) {
			for (const node of ['category.view', 'thread.create', 'post.create']) {
				stage(next, role.id, node, null)
			}
		}
		for (const [roleId, node, value] of preset.grants) stage(next, roleId, node, value)
		setDraft(next)
	}

	return (
		<section>
			<SectionLabel actions={<Check label={t`全部权限`} checked={all} onChange={setAll} />}>
				<Trans>版块权限</Trans>
			</SectionLabel>
			<div className="mb-3 flex flex-wrap items-center gap-1.5">
				{PRESETS.map((preset) => (
					<Button key={preset.id} size="sm" tone="outline" onPress={() => apply(preset)}>
						{i18n._(preset.label)}
					</Button>
				))}
			</div>
			<Panel className="overflow-x-auto">
				<table className="w-full text-left text-meta">
					<thead>
						<tr>
							<th className="text-ink-faint px-3 py-2 font-normal">
								<Trans>权限</Trans>
							</th>
							{roles.map((role) => (
								<th key={role.id} className="text-ink-strong px-1.5 py-2 whitespace-nowrap">
									{roleName(role.id)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{nodes.map((node) => (
							<tr key={node.node} className="border-line-soft border-t">
								<th
									scope="row"
									title={node.node}
									className="text-ink min-w-28 px-3 py-1.5 font-normal"
								>
									{node.label}
								</th>
								{roles.map((role) => {
									if (role.id === 'guest' && !node.guestAllowed) {
										return <td key={role.id} />
									}
									const choice = choiceOf(draftedGrant(view, draft, role.id, node.node, categoryId))
									const allowed = previewRole(model, role.id, node.node, categoryId).value
									const name = roleName(role.id)
									const label = node.label
									return (
										<td key={role.id} className="px-1.5 py-1.5">
											<NativeSelect
												aria-label={`${name} ${label}`}
												className={`w-24 ${choice === 'inherit' ? 'opacity-60' : 'font-bold'}`}
												value={choice}
												onChange={(event) => {
													// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the options below
													const next = event.currentTarget.value as GrantChoice
													setDraft(stage(new Map(draft), role.id, node.node, valueOfChoice(next)))
												}}
											>
												<option value="inherit">{allowed ? t`默认可` : t`默认否`}</option>
												<option value="allow">{t`允许`}</option>
												{!(role.id === 'admin' && ADMIN_PROTECTED_NODES.has(node.node)) && (
													<option value="deny">{t`禁止`}</option>
												)}
											</NativeSelect>
										</td>
									)
								})}
							</tr>
						))}
					</tbody>
				</table>
			</Panel>
			<SaveBar
				count={draft.size}
				pending={change.pending === 'save'}
				error={change.error}
				onDiscard={() => {
					setDraft(new Map())
					change.clearError()
				}}
				onSave={async () => {
					const result = await change.send('save', 'POST', '/admin/roles/grants', draftBody(draft))
					if (result.ok) setDraft(new Map())
				}}
			/>
		</section>
	)
}

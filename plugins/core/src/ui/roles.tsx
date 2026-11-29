import {
	ActionIcon,
	Alert,
	Autocomplete,
	Badge,
	Button,
	Card,
	ColorInput,
	Divider,
	Group,
	Loader,
	Modal,
	MultiSelect,
	NumberInput,
	SegmentedControl,
	Select,
	Stack,
	Switch,
	Table,
	Text,
	Textarea,
	TextInput,
	Title,
} from '@mantine/core'
import { IconKey, IconPencil, IconPlus, IconShieldCheck, IconTrash } from '@tabler/icons-react'
import { useState, type FormEvent } from 'react'
import type {
	AdminGrant,
	AdminPermissionGroup,
	AdminPermissionNode,
	AdminRoleDetail,
	AdminRoleInput,
	AdminRolesView,
} from '../workbench.ts'
import { failure, formatTime, isoOf, report, type Host } from './admin-shared.ts'
import {
	checkPermission,
	createRole,
	deleteRole,
	rolesQuery,
	setRoleGrant,
	setUserGrant,
	setUserRole,
	updateRole,
	userPermissionsQuery,
} from './admin.scope.ts'

const BUILT_IN_ORDER = ['guest', 'member', 'moderator', 'admin']
const IMPLIED = new Set(['guest', 'member'])
const GLOBAL = '__global__'

/** Whether a built-in role holds a node by its declared default. */
function holdsByDefault(roleId: string, node: AdminPermissionNode): boolean {
	const role = BUILT_IN_ORDER.indexOf(roleId)
	const floor = node.default === null ? -1 : BUILT_IN_ORDER.indexOf(node.default)
	return role >= 0 && floor >= 0 && role >= floor
}

function RoleBadge({ role }: { role: Pick<AdminRoleDetail, 'name' | 'color'> }) {
	return (
		<Badge variant="light" color={role.color ?? 'gray'} size="sm">
			{role.name}
		</Badge>
	)
}

type GrantState = 'inherit' | 'allow' | 'deny'

const STATE_DATA = [
	{ value: 'inherit', label: '继承' },
	{ value: 'allow', label: '允许' },
	{ value: 'deny', label: '禁止' },
]

/**
 * Every registered node with a three-way switch: inherit (no grant here), allow or deny. Grants
 * on wildcards or on nodes no running plugin declares are listed below, with a way to add one.
 */
function GrantEditor({
	groups,
	grants,
	categoryId,
	defaultsOf,
	busy,
	onSet,
}: {
	groups: readonly AdminPermissionGroup[]
	grants: readonly AdminGrant[]
	categoryId: string | null
	/** The built-in role whose defaults to show, if any. */
	defaultsOf: string | null
	busy: boolean
	onSet: (node: string, value: boolean | null) => void
}) {
	const [pattern, setPattern] = useState('')
	const here = grants.filter((grant) => grant.categoryId === categoryId)
	const known = new Set(groups.flatMap((group) => group.nodes.map((node) => node.node)))
	const stateOf = (node: string): GrantState => {
		const grant = here.find((candidate) => candidate.node === node)
		return grant === undefined ? 'inherit' : grant.value ? 'allow' : 'deny'
	}
	const set = (node: string, state: string) =>
		onSet(node, state === 'inherit' ? null : state === 'allow')
	const others = here.filter((grant) => !known.has(grant.node))

	return (
		<Stack gap="md">
			{groups.map((group) => {
				const nodes = group.nodes.filter((node) => categoryId === null || node.contextual)
				if (nodes.length === 0) return null
				return (
					<Stack key={group.id} gap={4}>
						<Text fw={600} size="sm">
							{group.label}
						</Text>
						<Table verticalSpacing={4}>
							<Table.Tbody>
								{nodes.map((node) => (
									<Table.Tr key={node.node}>
										<Table.Td>
											<Text size="sm">{node.label}</Text>
											<Text size="xs" c="dimmed" ff="monospace">
												{node.node}
											</Text>
											{node.description !== '' && (
												<Text size="xs" c="dimmed">
													{node.description}
												</Text>
											)}
										</Table.Td>
										<Table.Td w={90}>
											{defaultsOf !== null && categoryId === null && (
												<Text size="xs" c="dimmed">
													默认{holdsByDefault(defaultsOf, node) ? '允许' : '无'}
												</Text>
											)}
										</Table.Td>
										<Table.Td w={200} ta="right">
											<SegmentedControl
												size="xs"
												data={STATE_DATA}
												value={stateOf(node.node)}
												disabled={busy}
												onChange={(state) => set(node.node, state)}
											/>
										</Table.Td>
									</Table.Tr>
								))}
							</Table.Tbody>
						</Table>
					</Stack>
				)
			})}
			<Divider label="通配符与其他节点" labelPosition="left" />
			{others.length === 0 ? (
				<Text size="xs" c="dimmed">
					没有。通配符如 thread.* 匹配其下所有节点，* 匹配全部；同一层里精确节点优先。
				</Text>
			) : (
				<Table verticalSpacing={4}>
					<Table.Tbody>
						{others.map((grant) => (
							<Table.Tr key={grant.node}>
								<Table.Td>
									<Text size="sm" ff="monospace">
										{grant.node}
									</Text>
								</Table.Td>
								<Table.Td>
									<Badge color={grant.value ? 'green' : 'red'} variant="light" size="sm">
										{grant.value ? '允许' : '禁止'}
									</Badge>
								</Table.Td>
								<Table.Td ta="right">
									<ActionIcon
										variant="subtle"
										color="red"
										aria-label="移除"
										disabled={busy}
										onClick={() => onSet(grant.node, null)}
									>
										<IconTrash size={16} />
									</ActionIcon>
								</Table.Td>
							</Table.Tr>
						))}
					</Table.Tbody>
				</Table>
			)}
			<Group align="flex-end">
				<TextInput
					label="节点或通配符"
					placeholder="thread.*"
					value={pattern}
					onChange={(event) => setPattern(event.currentTarget.value)}
					style={{ flex: 1 }}
				/>
				<Button
					variant="light"
					color="green"
					disabled={busy || pattern.trim() === ''}
					onClick={() => {
						onSet(pattern.trim(), true)
						setPattern('')
					}}
				>
					允许
				</Button>
				<Button
					variant="light"
					color="red"
					disabled={busy || pattern.trim() === ''}
					onClick={() => {
						onSet(pattern.trim(), false)
						setPattern('')
					}}
				>
					禁止
				</Button>
			</Group>
		</Stack>
	)
}

/** Global or one category: where a grant applies. */
function ContextSelect({
	view,
	value,
	onChange,
	label = '生效范围',
}: {
	view: AdminRolesView
	value: string | null
	onChange: (categoryId: string | null) => void
	label?: string
}) {
	return (
		<Select
			label={label}
			allowDeselect={false}
			value={value ?? GLOBAL}
			onChange={(next) => onChange(next === null || next === GLOBAL ? null : next)}
			data={[
				{ value: GLOBAL, label: '全局' },
				...view.categories.map((category) => ({
					value: category.id,
					label: `版块：${category.name}`,
				})),
			]}
		/>
	)
}

function RoleGrantsModal({
	host,
	view,
	role,
	onClose,
}: {
	host: Host
	view: AdminRolesView
	role: AdminRoleDetail
	onClose: () => void
}) {
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const change = setRoleGrant.useMutation()
	const set = async (node: string, value: boolean | null) => {
		try {
			report(
				host,
				await change.mutateAsync({
					roleId: role.id,
					change: { node, categoryId, value, expiresAt: null },
				}),
				'权限已更新',
			)
		} catch (error) {
			failure(host, error)
		}
	}
	return (
		<Modal opened onClose={onClose} size="xl" title={`「${role.name}」的权限`}>
			<Stack gap="md">
				<Text size="sm" c="dimmed">
					「继承」不在这个角色上设置，交给它继承的角色或更弱的角色决定。版块范围的设置只在该版块里生效，并优先于这个角色的全局设置。
				</Text>
				<ContextSelect view={view} value={categoryId} onChange={setCategoryId} />
				<GrantEditor
					groups={view.groups}
					grants={role.grants}
					categoryId={categoryId}
					defaultsOf={role.builtIn ? role.id : null}
					busy={change.isPending}
					onSet={(node, value) => void set(node, value)}
				/>
			</Stack>
		</Modal>
	)
}

type RoleDraft = {
	id: string
	name: string
	description: string
	weight: number
	parents: string[]
	color: string
	badge: boolean
}

function RoleForm({
	view,
	initial,
	existing,
	busy,
	onSubmit,
	onCancel,
}: {
	view: AdminRolesView
	initial: RoleDraft
	existing: AdminRoleDetail | null
	busy: boolean
	onSubmit: (input: AdminRoleInput) => void
	onCancel: () => void
}) {
	const [draft, setDraft] = useState(initial)
	const builtIn = existing?.builtIn === true
	const submit = (event: FormEvent) => {
		event.preventDefault()
		onSubmit({
			id: draft.id.trim(),
			name: draft.name,
			description: draft.description,
			weight: draft.weight,
			parents: draft.parents,
			color: draft.color.trim() === '' ? null : draft.color.trim(),
			badge: draft.badge,
		})
	}
	return (
		<form onSubmit={submit}>
			<Stack gap="sm">
				<TextInput
					label="标识"
					description="小写字母开头，只含小写字母、数字和连字符；创建后不能改。"
					required
					disabled={existing !== null}
					value={draft.id}
					onChange={(event) => setDraft({ ...draft, id: event.currentTarget.value })}
				/>
				<TextInput
					label="名称"
					required
					value={draft.name}
					onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
				/>
				<NumberInput
					label="权重"
					description={
						builtIn
							? '内置角色的权重固定。'
							: `${view.weightRange.min}–${view.weightRange.max}，不能与其他角色相同。权重高的角色先决定；成员 100，版主 500，管理员 1000。`
					}
					disabled={builtIn}
					min={view.weightRange.min}
					max={view.weightRange.max}
					value={draft.weight}
					onChange={(value) =>
						setDraft({ ...draft, weight: typeof value === 'number' ? value : 0 })
					}
				/>
				<MultiSelect
					label="继承自"
					description={
						builtIn ? '内置角色的继承关系固定。' : '拥有继承角色的全部授权，自己的设置优先。'
					}
					disabled={builtIn}
					data={view.roles
						.filter((role) => role.id !== existing?.id)
						.map((role) => ({ value: role.id, label: role.name }))}
					value={draft.parents}
					onChange={(parents) => setDraft({ ...draft, parents })}
				/>
				<Group grow align="flex-start">
					<ColorInput
						label="徽章颜色"
						placeholder="默认"
						format="hex"
						value={draft.color}
						onChange={(color) => setDraft({ ...draft, color })}
					/>
					<Switch
						mt="xl"
						label="显示为徽章"
						checked={draft.badge}
						onChange={(event) => setDraft({ ...draft, badge: event.currentTarget.checked })}
					/>
				</Group>
				<Textarea
					label="说明"
					autosize
					minRows={2}
					value={draft.description}
					onChange={(event) => setDraft({ ...draft, description: event.currentTarget.value })}
				/>
				<Group justify="flex-end">
					<Button variant="default" onClick={onCancel} disabled={busy}>
						取消
					</Button>
					<Button type="submit" loading={busy}>
						保存
					</Button>
				</Group>
			</Stack>
		</form>
	)
}

/** A free weight for a new role: just above member, or the first gap after it. */
function freeWeight(view: AdminRolesView): number {
	const taken = new Set(view.roles.map((role) => role.weight))
	for (let weight = 200; weight <= view.weightRange.max; weight += 10) {
		if (!taken.has(weight)) return weight
	}
	return view.weightRange.min
}

/** Asks whether an account (or a guest) holds a node, and which grant decided. */
function PermissionCheck({ view, userId }: { view: AdminRolesView; userId: string | null }) {
	const [node, setNode] = useState('')
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const check = checkPermission.useMutation()
	const nodes = view.groups.flatMap((group) => group.nodes.map((entry) => entry.node))
	return (
		<Stack gap="xs">
			<Group align="flex-end">
				<Autocomplete
					label="权限节点"
					data={nodes}
					value={node}
					onChange={setNode}
					style={{ flex: 1 }}
				/>
				<ContextSelect view={view} value={categoryId} onChange={setCategoryId} label="在" />
				<Button
					variant="light"
					leftSection={<IconShieldCheck size={16} />}
					disabled={node.trim() === ''}
					loading={check.isPending}
					onClick={() => check.mutate({ userId, node: node.trim(), categoryId })}
				>
					检查
				</Button>
			</Group>
			{check.data && (
				<Alert color={check.data.allowed ? 'green' : 'red'} variant="light">
					{check.data.reason}
				</Alert>
			)}
		</Stack>
	)
}

export function RolesPanel({ host }: { host: Host }) {
	const roles = rolesQuery.useQuery()
	const create = createRole.useMutation()
	const update = updateRole.useMutation()
	const remove = deleteRole.useMutation()
	const [editing, setEditing] = useState<AdminRoleDetail | 'new' | null>(null)
	const [grantsOf, setGrantsOf] = useState<string | null>(null)

	if (roles.status === 'pending') return <Loader size="sm" />
	if (roles.data === undefined) return <Alert color="red" title="读取失败" />
	const view = roles.data
	const names = new Map(view.roles.map((role) => [role.id, role.name]))
	const grantsRole = view.roles.find((role) => role.id === grantsOf) ?? null

	const save = async (input: AdminRoleInput) => {
		try {
			const result =
				editing === 'new'
					? await create.mutateAsync(input)
					: editing !== null
						? await update.mutateAsync({ id: editing.id, input })
						: null
			if (result && report(host, result, editing === 'new' ? '角色已创建' : '角色已保存')) {
				setEditing(null)
			}
		} catch (error) {
			failure(host, error)
		}
	}

	const confirmDelete = async (role: AdminRoleDetail) => {
		const confirmed = await host.confirm({
			title: '删除角色',
			message: `确定删除“${role.name}”吗？持有它的账号会失去它，继承它的角色改为继承它所继承的角色。`,
			confirmLabel: '删除',
			tone: 'danger',
		})
		if (!confirmed) return
		try {
			report(host, await remove.mutateAsync(role.id), '角色已删除')
		} catch (error) {
			failure(host, error)
		}
	}

	return (
		<Stack gap="md">
			<Group justify="space-between" align="flex-start">
				<Text size="sm" c="dimmed" maw={640}>
					检查权限时，先看账号自身的授权，再按权重从高到低看它的每个角色（含继承的角色），第一个有设置的决定结果；同一层里版块范围优先于全局。内置角色没有设置时使用插件声明的默认值。
				</Text>
				<Button leftSection={<IconPlus size={16} />} onClick={() => setEditing('new')}>
					新建角色
				</Button>
			</Group>
			<Table striped highlightOnHover verticalSpacing="xs">
				<Table.Thead>
					<Table.Tr>
						<Table.Th>名称</Table.Th>
						<Table.Th>标识</Table.Th>
						<Table.Th ta="right">权重</Table.Th>
						<Table.Th>继承自</Table.Th>
						<Table.Th ta="right">授权</Table.Th>
						<Table.Th />
					</Table.Tr>
				</Table.Thead>
				<Table.Tbody>
					{view.roles.map((role) => (
						<Table.Tr key={role.id}>
							<Table.Td>
								<Group gap="xs" wrap="nowrap">
									<RoleBadge role={role} />
									{role.builtIn && (
										<Text size="xs" c="dimmed">
											内置
										</Text>
									)}
								</Group>
								{role.description !== '' && (
									<Text size="xs" c="dimmed">
										{role.description}
									</Text>
								)}
							</Table.Td>
							<Table.Td>
								<Text size="sm" ff="monospace">
									{role.id}
								</Text>
							</Table.Td>
							<Table.Td ta="right">{role.weight}</Table.Td>
							<Table.Td>
								<Text size="sm">
									{role.parents.map((parent) => names.get(parent) ?? parent).join('、') || '—'}
								</Text>
							</Table.Td>
							<Table.Td ta="right">{role.grants.length}</Table.Td>
							<Table.Td>
								<Group gap={4} justify="flex-end" wrap="nowrap">
									<ActionIcon
										variant="subtle"
										aria-label="权限"
										onClick={() => setGrantsOf(role.id)}
									>
										<IconKey size={16} />
									</ActionIcon>
									<ActionIcon variant="subtle" aria-label="编辑" onClick={() => setEditing(role)}>
										<IconPencil size={16} />
									</ActionIcon>
									<ActionIcon
										variant="subtle"
										color="red"
										aria-label="删除"
										disabled={role.builtIn}
										onClick={() => void confirmDelete(role)}
									>
										<IconTrash size={16} />
									</ActionIcon>
								</Group>
							</Table.Td>
						</Table.Tr>
					))}
				</Table.Tbody>
			</Table>
			<Card withBorder padding="md">
				<Stack gap="xs">
					<Title order={5}>游客的权限检查</Title>
					<PermissionCheck view={view} userId={null} />
				</Stack>
			</Card>
			<Modal
				opened={editing !== null}
				onClose={() => setEditing(null)}
				title={editing === 'new' ? '新建角色' : '编辑角色'}
			>
				{editing !== null && (
					<RoleForm
						view={view}
						existing={editing === 'new' ? null : editing}
						initial={
							editing === 'new'
								? {
										id: '',
										name: '',
										description: '',
										weight: freeWeight(view),
										parents: ['member'],
										color: '',
										badge: true,
									}
								: {
										id: editing.id,
										name: editing.name,
										description: editing.description,
										weight: editing.weight,
										parents: [...editing.parents],
										color: editing.color ?? '',
										badge: editing.badge,
									}
						}
						busy={create.isPending || update.isPending}
						onSubmit={(input) => void save(input)}
						onCancel={() => setEditing(null)}
					/>
				)}
			</Modal>
			{grantsRole && (
				<RoleGrantsModal
					host={host}
					view={view}
					role={grantsRole}
					onClose={() => setGrantsOf(null)}
				/>
			)}
		</Stack>
	)
}

function UserPermissionsModal({
	host,
	user,
	onClose,
}: {
	host: Host
	user: Readonly<{ id: string; displayName: string }>
	onClose: () => void
}) {
	const roles = rolesQuery.useQuery()
	const held = userPermissionsQuery.useQuery(user.id)
	const changeRole = setUserRole.useMutation()
	const changeGrant = setUserGrant.useMutation()
	const [roleId, setRoleId] = useState<string | null>(null)
	const [roleExpiry, setRoleExpiry] = useState('')
	const [node, setNode] = useState('')
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const [value, setValue] = useState('allow')
	const [grantExpiry, setGrantExpiry] = useState('')

	const assign = async (granted: boolean, id: string, expiresAt: string | null) => {
		try {
			report(
				host,
				await changeRole.mutateAsync({ userId: user.id, roleId: id, granted, expiresAt }),
				granted ? '角色已授予' : '角色已撤销',
			)
		} catch (error) {
			failure(host, error)
		}
	}
	const grant = async (
		grantNode: string,
		grantCategory: string | null,
		grantValue: boolean | null,
		expiresAt: string | null,
	) => {
		try {
			return report(
				host,
				await changeGrant.mutateAsync({
					userId: user.id,
					change: { node: grantNode, categoryId: grantCategory, value: grantValue, expiresAt },
				}),
				grantValue === null ? '授权已移除' : '授权已保存',
			)
		} catch (error) {
			failure(host, error)
			return false
		}
	}

	const addRole = async () => {
		if (roleId === null) return
		await assign(true, roleId, isoOf(roleExpiry))
		setRoleId(null)
		setRoleExpiry('')
	}
	const addGrant = async () => {
		if (!(await grant(node.trim(), categoryId, value === 'allow', isoOf(grantExpiry)))) return
		setNode('')
		setGrantExpiry('')
	}

	const body = () => {
		if (roles.status === 'pending' || held.status === 'pending') return <Loader size="sm" />
		if (roles.data === undefined || !held.data) return <Alert color="red" title="读取失败" />
		const view = roles.data
		const permissions = held.data
		const byId = new Map(view.roles.map((role) => [role.id, role]))
		const categoryName = (id: string | null) =>
			id === null ? '全局' : (view.categories.find((category) => category.id === id)?.name ?? id)
		const assignable = view.roles.filter(
			(role) =>
				!IMPLIED.has(role.id) && !permissions.roles.some((entry) => entry.roleId === role.id),
		)
		const nodes = view.groups.flatMap((group) => group.nodes.map((entry) => entry.node))
		return (
			<Stack gap="md">
				<Title order={5}>角色</Title>
				<Text size="xs" c="dimmed">
					每个账号都自动拥有「成员」（未登录时为「游客」）。
				</Text>
				{permissions.roles.length === 0 ? (
					<Text size="sm" c="dimmed">
						没有额外的角色。
					</Text>
				) : (
					<Table verticalSpacing={4}>
						<Table.Tbody>
							{permissions.roles.map((entry) => {
								const role = byId.get(entry.roleId)
								return (
									<Table.Tr key={entry.roleId}>
										<Table.Td>{role ? <RoleBadge role={role} /> : entry.roleId}</Table.Td>
										<Table.Td>
											<Text size="sm">到期：{formatTime(entry.expiresAt)}</Text>
										</Table.Td>
										<Table.Td ta="right">
											<ActionIcon
												variant="subtle"
												color="red"
												aria-label="撤销"
												disabled={changeRole.isPending}
												onClick={() => void assign(false, entry.roleId, null)}
											>
												<IconTrash size={16} />
											</ActionIcon>
										</Table.Td>
									</Table.Tr>
								)
							})}
						</Table.Tbody>
					</Table>
				)}
				<Group align="flex-end">
					<Select
						label="授予角色"
						data={assignable.map((role) => ({ value: role.id, label: role.name }))}
						value={roleId}
						onChange={setRoleId}
						style={{ flex: 1 }}
					/>
					<TextInput
						label="到期（留空为永久）"
						type="datetime-local"
						value={roleExpiry}
						onChange={(event) => setRoleExpiry(event.currentTarget.value)}
					/>
					<Button
						variant="light"
						disabled={roleId === null}
						loading={changeRole.isPending}
						onClick={() => void addRole()}
					>
						授予
					</Button>
				</Group>

				<Divider />
				<Title order={5}>账号自身的授权</Title>
				<Text size="xs" c="dimmed">
					优先于这个账号的所有角色。可以设置到期时间，到期后自动失效。
				</Text>
				{permissions.grants.length === 0 ? (
					<Text size="sm" c="dimmed">
						没有。
					</Text>
				) : (
					<Table verticalSpacing={4}>
						<Table.Tbody>
							{permissions.grants.map((entry) => (
								<Table.Tr key={`${entry.node}|${entry.categoryId ?? ''}`}>
									<Table.Td>
										<Text size="sm" ff="monospace">
											{entry.node}
										</Text>
									</Table.Td>
									<Table.Td>
										<Text size="sm">{categoryName(entry.categoryId)}</Text>
									</Table.Td>
									<Table.Td>
										<Badge color={entry.value ? 'green' : 'red'} variant="light" size="sm">
											{entry.value ? '允许' : '禁止'}
										</Badge>
									</Table.Td>
									<Table.Td>
										<Text size="sm">到期：{formatTime(entry.expiresAt)}</Text>
									</Table.Td>
									<Table.Td ta="right">
										<ActionIcon
											variant="subtle"
											color="red"
											aria-label="移除"
											disabled={changeGrant.isPending}
											onClick={() => void grant(entry.node, entry.categoryId, null, null)}
										>
											<IconTrash size={16} />
										</ActionIcon>
									</Table.Td>
								</Table.Tr>
							))}
						</Table.Tbody>
					</Table>
				)}
				<Group align="flex-end">
					<Autocomplete
						label="节点或通配符"
						data={nodes}
						value={node}
						onChange={setNode}
						style={{ flex: 1 }}
					/>
					<ContextSelect view={view} value={categoryId} onChange={setCategoryId} />
				</Group>
				<Group align="flex-end">
					<SegmentedControl
						data={[
							{ value: 'allow', label: '允许' },
							{ value: 'deny', label: '禁止' },
						]}
						value={value}
						onChange={setValue}
					/>
					<TextInput
						label="到期（留空为永久）"
						type="datetime-local"
						value={grantExpiry}
						onChange={(event) => setGrantExpiry(event.currentTarget.value)}
						style={{ flex: 1 }}
					/>
					<Button
						variant="light"
						disabled={node.trim() === ''}
						loading={changeGrant.isPending}
						onClick={() => void addGrant()}
					>
						添加
					</Button>
				</Group>

				<Divider />
				<Title order={5}>权限检查</Title>
				<PermissionCheck view={view} userId={user.id} />
			</Stack>
		)
	}

	return (
		<Modal opened onClose={onClose} size="xl" title={`${user.displayName} 的角色与权限`}>
			{body()}
		</Modal>
	)
}

/** The users table's button that opens an account's roles and grants. */
export function UserPermissionsButton({
	host,
	user,
}: {
	host: Host
	user: Readonly<{ id: string; displayName: string }>
}) {
	const [open, setOpen] = useState(false)
	return (
		<>
			<Button size="xs" variant="light" onClick={() => setOpen(true)}>
				管理
			</Button>
			{open && <UserPermissionsModal host={host} user={user} onClose={() => setOpen(false)} />}
		</>
	)
}

/** Assigned roles as badges, by name. */
export function RoleBadges({ roleIds }: { roleIds: readonly string[] }) {
	const roles = rolesQuery.useQuery()
	const byId = new Map((roles.data?.roles ?? []).map((role) => [role.id, role]))
	if (roleIds.length === 0) {
		return (
			<Text size="sm" c="dimmed">
				成员
			</Text>
		)
	}
	return (
		<Group gap={4} wrap="nowrap">
			{roleIds.map((id) => {
				const role = byId.get(id)
				return role ? (
					<RoleBadge key={id} role={role} />
				) : (
					<Badge key={id} size="sm">
						{id}
					</Badge>
				)
			})}
		</Group>
	)
}

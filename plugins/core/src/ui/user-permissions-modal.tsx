import {
	ActionIcon,
	Alert,
	Badge,
	Box,
	Button,
	Collapse,
	Divider,
	Group,
	Loader,
	Modal,
	SegmentedControl,
	Select,
	Stack,
	Switch,
	Table,
	Text,
	TextInput,
	Title,
	UnstyledButton,
} from '@mantine/core'
import { IconChevronDown, IconChevronRight, IconClockEdit, IconTrash } from '@tabler/icons-react'
import { useState } from 'react'
import type { AdminGrant } from '../workbench.ts'
import {
	failure,
	formatTime,
	IMPLIED_ROLES,
	parseExpiryDraft,
	report,
	toDateTimeLocal,
	type ExpiryMode,
	type Host,
} from './admin-shared.ts'
import { rolesQuery, setUserGrant, setUserRole, userPermissionsQuery } from './admin.scope.ts'
import {
	ContextSelect,
	ExpiryPicker,
	MetaList,
	NodePicker,
	RoleBadge,
} from './permission-controls.tsx'
import { PermissionSimulator } from './permission-simulator.tsx'

export function UserPermissionsModal({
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
	const [roleCategoryId, setRoleCategoryId] = useState<string | null>(null)
	const [roleExpiryMode, setRoleExpiryMode] = useState<ExpiryMode>('forever')
	const [roleCustomExpiry, setRoleCustomExpiry] = useState('')
	const [roleError, setRoleError] = useState<string | null>(null)

	const [editingRoleKey, setEditingRoleKey] = useState<string | null>(null)
	const [editRoleMode, setEditRoleMode] = useState<ExpiryMode>('forever')
	const [editRoleCustom, setEditRoleCustom] = useState('')

	const [wildcardMode, setWildcardMode] = useState(false)
	const [node, setNode] = useState('')
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const [value, setValue] = useState('allow')
	const [grantExpiryMode, setGrantExpiryMode] = useState<ExpiryMode>('forever')
	const [grantCustomExpiry, setGrantCustomExpiry] = useState('')
	const [grantError, setGrantError] = useState<string | null>(null)

	const [showSim, setShowSim] = useState(false)

	const assign = async (
		granted: boolean,
		id: string,
		catId: string | null,
		expiresAt: string | null,
	) => {
		try {
			return report(
				host,
				await changeRole.mutateAsync({
					userId: user.id,
					roleId: id,
					categoryId: catId,
					granted,
					expiresAt,
				}),
				granted ? '角色已授予' : '角色已撤销',
			)
		} catch (error) {
			failure(host, error)
			return false
		}
	}

	const confirmRevokeRole = async (id: string, roleName: string, catId: string | null) => {
		const confirmed = await host.confirm({
			title: '撤销用户角色',
			message: `确定撤销「${user.displayName}」的「${roleName}」角色吗？`,
			confirmLabel: '撤销',
			tone: 'danger',
		})
		if (!confirmed) return
		await assign(false, id, catId, null)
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

	const confirmRemoveGrant = async (entry: AdminGrant, label: string | undefined) => {
		const confirmed = await host.confirm({
			title: '移除直接授权',
			message: `确定移除「${user.displayName}」对「${label ?? entry.node}」的直接授权吗？`,
			confirmLabel: '移除',
			tone: 'danger',
		})
		if (!confirmed) return
		await grant(entry.node, entry.categoryId, null, null)
	}

	const addRole = async () => {
		setRoleError(null)
		if (roleId === null) return
		const parsed = parseExpiryDraft(roleExpiryMode, roleCustomExpiry)
		if (!parsed.ok) {
			setRoleError(parsed.message)
			return
		}
		if (await assign(true, roleId, roleId === 'admin' ? null : roleCategoryId, parsed.value)) {
			setRoleId(null)
			setRoleCategoryId(null)
			setRoleExpiryMode('forever')
			setRoleCustomExpiry('')
		}
	}

	const saveEditedRoleExpiry = async (targetRoleId: string, targetCatId: string | null) => {
		setRoleError(null)
		const parsed = parseExpiryDraft(editRoleMode, editRoleCustom)
		if (!parsed.ok) {
			setRoleError(parsed.message)
			return
		}
		if (await assign(true, targetRoleId, targetCatId, parsed.value)) {
			setEditingRoleKey(null)
		}
	}

	const addGrant = async () => {
		setGrantError(null)
		if (node.trim() === '') return
		const parsed = parseExpiryDraft(grantExpiryMode, grantCustomExpiry)
		if (!parsed.ok) {
			setGrantError(parsed.message)
			return
		}
		if (await grant(node.trim(), categoryId, value === 'allow', parsed.value)) {
			setNode('')
			setGrantExpiryMode('forever')
			setGrantCustomExpiry('')
		}
	}

	const body = () => {
		if (roles.status === 'pending' || held.status === 'pending') return <Loader size="sm" />
		if (roles.data === undefined || !held.data) return <Alert color="red" title="读取失败" />
		const view = roles.data
		const permissions = held.data
		const byId = new Map(view.roles.map((role) => [role.id, role]))
		const nodeLabels = new Map(
			view.groups.flatMap((g) => g.nodes.map((n) => [n.node, n.label] as const)),
		)
		const categoryName = (id: string | null) =>
			id === null ? '全局' : `版块：${view.categories.find((c) => c.id === id)?.name ?? id}`
		const assignable = view.roles.filter((role) => !IMPLIED_ROLES.has(role.id))

		return (
			<Stack gap="md">
				<Title order={5}>角色</Title>
				<Text size="xs" c="dimmed">
					每个账号都自动拥有「成员」（未登录时为「游客」）。角色可全局授予，也可限定只在某个版块生效。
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
								const rowKey = `${entry.roleId}|${entry.categoryId ?? ''}`
								const isEditing = editingRoleKey === rowKey
								return (
									<Table.Tr key={rowKey}>
										<Table.Td>{role ? <RoleBadge role={role} /> : entry.roleId}</Table.Td>
										<Table.Td>
											<Badge
												variant="light"
												color={entry.categoryId === null ? 'gray' : 'blue'}
												size="sm"
											>
												{categoryName(entry.categoryId)}
											</Badge>
										</Table.Td>
										<Table.Td>
											{isEditing ? (
												<Group gap="xs" align="flex-end" wrap="wrap">
													<ExpiryPicker
														mode={editRoleMode}
														custom={editRoleCustom}
														onModeChange={setEditRoleMode}
														onCustomChange={setEditRoleCustom}
														label=""
													/>
													<Button
														size="compact-xs"
														loading={changeRole.isPending}
														onClick={() =>
															void saveEditedRoleExpiry(entry.roleId, entry.categoryId)
														}
													>
														保存
													</Button>
													<Button
														size="compact-xs"
														variant="default"
														onClick={() => setEditingRoleKey(null)}
													>
														取消
													</Button>
												</Group>
											) : (
												<Text size="sm">到期：{formatTime(entry.expiresAt)}</Text>
											)}
										</Table.Td>
										<Table.Td ta="right">
											<Group gap={4} justify="flex-end" wrap="nowrap">
												<ActionIcon
													variant="subtle"
													aria-label="修改期限"
													disabled={changeRole.isPending}
													onClick={() => {
														setEditingRoleKey(rowKey)
														setEditRoleMode(entry.expiresAt === null ? 'forever' : 'custom')
														setEditRoleCustom(toDateTimeLocal(entry.expiresAt))
														setRoleError(null)
													}}
												>
													<IconClockEdit size={16} />
												</ActionIcon>
												<ActionIcon
													variant="subtle"
													color="red"
													aria-label="撤销"
													disabled={changeRole.isPending}
													onClick={() =>
														void confirmRevokeRole(
															entry.roleId,
															role?.name ?? entry.roleId,
															entry.categoryId,
														)
													}
												>
													<IconTrash size={16} />
												</ActionIcon>
											</Group>
										</Table.Td>
									</Table.Tr>
								)
							})}
						</Table.Tbody>
					</Table>
				)}
				<Group align="flex-end" wrap="wrap">
					<Select
						label="授予角色"
						placeholder="选择角色"
						data={assignable.map((role) => ({ value: role.id, label: role.name }))}
						value={roleId}
						onChange={(next) => {
							setRoleId(next)
							if (next === 'admin') setRoleCategoryId(null)
						}}
						w={150}
					/>
					{roleId !== 'admin' && (
						<Box miw={160}>
							<ContextSelect
								view={view}
								value={roleCategoryId}
								onChange={setRoleCategoryId}
								label="范围"
							/>
						</Box>
					)}
					<ExpiryPicker
						mode={roleExpiryMode}
						custom={roleCustomExpiry}
						onModeChange={setRoleExpiryMode}
						onCustomChange={setRoleCustomExpiry}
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
				{roleError !== null && (
					<Alert color="red" variant="light">
						{roleError}
					</Alert>
				)}

				<Divider />
				<Title order={5}>账号直接授权</Title>
				<Text size="xs" c="dimmed">
					最高优先级，覆盖该账号的所有角色。到期后自动失效。
				</Text>
				{permissions.grants.length === 0 ? (
					<Text size="sm" c="dimmed">
						没有。
					</Text>
				) : (
					<Table verticalSpacing={4}>
						<Table.Tbody>
							{permissions.grants.map((entry: AdminGrant) => {
								const label = nodeLabels.get(entry.node)
								return (
									<Table.Tr key={`${entry.node}|${entry.categoryId ?? ''}`}>
										<Table.Td>
											{label && (
												<Text size="sm" fw={500}>
													{label}
												</Text>
											)}
											<Text size="xs" c={label ? 'dimmed' : undefined} ff="monospace">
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
												onClick={() => void confirmRemoveGrant(entry, label)}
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
				<Group align="flex-end" wrap="wrap">
					{wildcardMode ? (
						<TextInput
							label="通配符或节点"
							placeholder="thread.* 或 *"
							value={node}
							onChange={(event) => setNode(event.currentTarget.value)}
							style={{ flex: 1 }}
						/>
					) : (
						<NodePicker
							groups={view.groups}
							value={node === '' ? null : node}
							onChange={setNode}
							categoryId={categoryId}
						/>
					)}
					<ContextSelect view={view} value={categoryId} onChange={setCategoryId} />
				</Group>
				<Group align="flex-end" wrap="wrap">
					<SegmentedControl
						data={[
							{ value: 'allow', label: '允许' },
							{ value: 'deny', label: '禁止' },
						]}
						value={value}
						onChange={setValue}
					/>
					<ExpiryPicker
						mode={grantExpiryMode}
						custom={grantCustomExpiry}
						onModeChange={setGrantExpiryMode}
						onCustomChange={setGrantCustomExpiry}
					/>
					<Switch
						mb={6}
						size="xs"
						label="输入通配符"
						checked={wildcardMode}
						onChange={(event) => {
							setWildcardMode(event.currentTarget.checked)
							setNode('')
						}}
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
				{grantError !== null && (
					<Alert color="red" variant="light">
						{grantError}
					</Alert>
				)}

				<Divider />
				<UnstyledButton onClick={() => setShowSim((open) => !open)}>
					<Group gap={6}>
						{showSim ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />}
						<Title order={5}>检查该用户权限</Title>
					</Group>
				</UnstyledButton>
				<Collapse expanded={showSim}>
					<PermissionSimulator view={view} fixedUser={user} />
				</Collapse>
			</Stack>
		)
	}

	return (
		<Modal opened onClose={onClose} size="xl" title={`${user.displayName} 的角色与权限`}>
			{body()}
		</Modal>
	)
}

const EMPTY_SCOPED_ROLES: readonly Readonly<{ roleId: string; categoryId: string }>[] = []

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

/** Assigned roles as badges, by name (including category-scoped roles). */
export function RoleBadges({
	roleIds,
	scopedRoles = EMPTY_SCOPED_ROLES,
}: {
	roleIds: readonly string[]
	scopedRoles?: readonly Readonly<{ roleId: string; categoryId: string }>[]
}) {
	const roles = rolesQuery.useQuery()
	const byId = new Map((roles.data?.roles ?? []).map((role) => [role.id, role]))
	const catNames = new Map((roles.data?.categories ?? []).map((cat) => [cat.id, cat.name]))
	if (roleIds.length === 0 && scopedRoles.length === 0) {
		return (
			<Text size="sm" c="dimmed">
				成员
			</Text>
		)
	}
	return (
		<Group gap={4} wrap="wrap">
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
			{scopedRoles.map((entry) => {
				const role = byId.get(entry.roleId)
				const catName = catNames.get(entry.categoryId) ?? entry.categoryId
				return (
					<Badge key={`${entry.roleId}|${entry.categoryId}`} variant="outline" size="sm">
						<MetaList>
							<span>{role ? role.name : entry.roleId}</span>
							<span style={{ fontWeight: 400, opacity: 0.75 }}>{catName}</span>
						</MetaList>
					</Badge>
				)
			})}
		</Group>
	)
}

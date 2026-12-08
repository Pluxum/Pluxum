import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Divider,
	Group,
	Loader,
	Modal,
	Paper,
	Select,
	Stack,
	Switch,
	Table,
	Tabs,
	Text,
	Tooltip,
	UnstyledButton,
} from '@mantine/core'
import { IconCheck, IconMinus, IconShield, IconTrash, IconX } from '@tabler/icons-react'
import { useEffect, useState } from 'react'
import type {
	AdminCategory,
	AdminPermissionNode,
	AdminRoleDetail,
	AdminRolesView,
} from '../workbench.ts'
import {
	ADMIN_PROTECTED_NODES,
	compileAdminModel,
	failure,
	formatTime,
	grantKey,
	parseExpiryDraft,
	previewRoleNode,
	report,
	summarizeCategoryAccess,
	type ExpiryMode,
	type GrantOverride,
	type Host,
} from './admin-shared.ts'
import { categoryMembersQuery, rolesQuery, setRoleGrantsBatch, setUserRole } from './admin.scope.ts'
import { ExpiryPicker, MetaList, RoleBadge, UserSearchSelect } from './permission-controls.tsx'

const CORE_MATRIX_NODES = [
	'category.view',
	'thread.create',
	'post.create',
	'thread.moderate',
	'post.react',
] as const

const CORE_MATRIX_SET = new Set<string>(CORE_MATRIX_NODES)

type PresetId = 'public' | 'login' | 'announce' | 'readonly' | 'staff' | 'admin'

const PRESETS: readonly Readonly<{
	id: PresetId
	label: string
	hint: string
}>[] = [
	{ id: 'public', label: '公开讨论', hint: '所有人可见，登录成员可发帖和回复' },
	{ id: 'login', label: '仅登录可见', hint: '游客不可见，登录成员正常浏览发帖' },
	{ id: 'announce', label: '公告版块', hint: '所有人可见，仅管理员可发主题，成员可回复' },
	{ id: 'readonly', label: '只读公告', hint: '所有人可见，仅管理员可发主题和回复' },
	{ id: 'staff', label: '版务内部', hint: '仅版主及管理员可见、发帖和回复' },
	{ id: 'admin', label: '仅管理员', hint: '仅管理员可见、发帖和回复' },
]

export function CategoryAccessBadges({
	categoryId,
	view,
	onClick,
}: {
	categoryId: string
	view: AdminRolesView | undefined
	onClick: () => void
}) {
	if (!view) return null
	const model = compileAdminModel(view)
	const badges = summarizeCategoryAccess(model, view.roles, categoryId)
	return (
		<UnstyledButton onClick={onClick} aria-label="设置版块权限">
			<Group gap={4} wrap="wrap">
				{badges.length === 0 ? (
					<Badge variant="light" color="gray" size="sm">
						公开
					</Badge>
				) : (
					badges.map((badge) => (
						<Badge key={badge.label} variant="light" color={badge.tone} size="sm">
							{badge.label}
						</Badge>
					))
				)}
			</Group>
		</UnstyledButton>
	)
}

function MatrixTab({
	host,
	category,
	view,
	onDirtyChange,
}: {
	host: Host
	category: AdminCategory
	view: AdminRolesView
	onDirtyChange?: (dirty: boolean) => void
}) {
	const saveBatch = setRoleGrantsBatch.useMutation()
	const [draft, setDraft] = useState<Map<string, GrantOverride>>(() => new Map())
	const [showAllNodes, setShowAllNodes] = useState(false)

	useEffect(() => {
		onDirtyChange?.(draft.size > 0)
		return () => onDirtyChange?.(false)
	}, [draft.size, onDirtyChange])

	const rolesAsc = view.roles.toReversed()
	const previewModel = compileAdminModel(view, draft)

	const allContextualNodes: Array<{ groupLabel: string; node: AdminPermissionNode }> =
		view.groups.flatMap((group) =>
			group.nodes
				.filter((node) => node.contextual)
				.map((node) => ({ groupLabel: group.label, node })),
		)
	const coreOrder = new Map<string, number>(CORE_MATRIX_NODES.map((n, i) => [n, i]))
	const visibleNodes = (
		showAllNodes
			? allContextualNodes
			: allContextualNodes.filter((entry) => CORE_MATRIX_SET.has(entry.node.node))
	).toSorted((a, b) => {
		const ia = coreOrder.get(a.node.node) ?? 999
		const ib = coreOrder.get(b.node.node) ?? 999
		return ia - ib
	})

	const storedOf = (role: AdminRoleDetail, node: string): boolean | null =>
		role.grants.find((g) => g.node === node && g.categoryId === category.id)?.value ?? null

	const draftValueOf = (role: AdminRoleDetail, node: string): boolean | null => {
		const key = grantKey(role.id, node, category.id)
		return draft.has(key) ? draft.get(key)!.value : storedOf(role, node)
	}

	const setCell = (
		nextDraft: Map<string, GrantOverride>,
		role: AdminRoleDetail,
		node: string,
		value: boolean | null,
	) => {
		const key = grantKey(role.id, node, category.id)
		const stored = storedOf(role, node)
		if (value === stored) nextDraft.delete(key)
		else nextDraft.set(key, { roleId: role.id, node, categoryId: category.id, value })
	}

	const handleCellClick = (role: AdminRoleDetail, node: string, value: boolean | null) => {
		const next = new Map(draft)
		setCell(next, role, node, value)
		setDraft(next)
	}

	const applyPreset = (preset: PresetId) => {
		const next = new Map(draft)
		const targetNodes = ['category.view', 'thread.create', 'post.create'] as const
		for (const role of view.roles) {
			for (const node of targetNodes) setCell(next, role, node, null)
		}
		const byId = new Map(view.roles.map((r) => [r.id, r]))
		const put = (roleId: string, node: string, value: boolean) => {
			const role = byId.get(roleId)
			if (role) setCell(next, role, node, value)
		}
		switch (preset) {
			case 'public':
				break
			case 'login':
				put('guest', 'category.view', false)
				break
			case 'announce':
				put('member', 'thread.create', false)
				put('admin', 'thread.create', true)
				break
			case 'readonly':
				put('member', 'thread.create', false)
				put('member', 'post.create', false)
				put('admin', 'thread.create', true)
				put('admin', 'post.create', true)
				break
			case 'staff':
				put('guest', 'category.view', false)
				put('member', 'category.view', false)
				put('moderator', 'category.view', true)
				put('member', 'thread.create', false)
				put('moderator', 'thread.create', true)
				put('member', 'post.create', false)
				put('moderator', 'post.create', true)
				break
			case 'admin':
				put('guest', 'category.view', false)
				put('member', 'category.view', false)
				put('admin', 'category.view', true)
				put('member', 'thread.create', false)
				put('admin', 'thread.create', true)
				put('member', 'post.create', false)
				put('admin', 'post.create', true)
				break
		}
		setDraft(next)
	}

	const save = async () => {
		if (draft.size === 0) return
		try {
			const items = [...draft.values()].map((item) => ({
				roleId: item.roleId,
				change: {
					node: item.node,
					categoryId: item.categoryId,
					value: item.value,
					expiresAt: null,
				},
			}))
			const result = await saveBatch.mutateAsync(items)
			if (report(host, result, '版块权限已保存')) setDraft(new Map())
		} catch (error) {
			failure(host, error)
		}
	}

	return (
		<Stack gap="md">
			<Stack gap={6}>
				<Group justify="space-between" align="center">
					<Text size="sm" fw={500}>
						快捷预设
					</Text>
					<Switch
						size="xs"
						label="展开全部版块权限"
						checked={showAllNodes}
						onChange={(event) => setShowAllNodes(event.currentTarget.checked)}
					/>
				</Group>
				<Group gap={6} wrap="wrap">
					{PRESETS.map((preset) => (
						<Tooltip key={preset.id} label={preset.hint} withArrow>
							<Button
								size="xs"
								variant="light"
								disabled={saveBatch.isPending}
								onClick={() => applyPreset(preset.id)}
							>
								{preset.label}
							</Button>
						</Tooltip>
					))}
				</Group>
			</Stack>

			<Table.ScrollContainer minWidth={560}>
				<Table striped highlightOnHover verticalSpacing="xs">
					<Table.Thead>
						<Table.Tr>
							<Table.Th miw={180}>权限项</Table.Th>
							{rolesAsc.map((role) => (
								<Table.Th key={role.id} ta="center" miw={96}>
									<RoleBadge role={role} />
								</Table.Th>
							))}
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{visibleNodes.map(({ groupLabel, node }) => (
							<Table.Tr key={node.node}>
								<Table.Td>
									<Text size="sm" fw={500}>
										{node.label}
									</Text>
									<Text size="xs" c="dimmed" ff="monospace" component="div">
										{showAllNodes ? (
											<MetaList>
												<Text span inherit ff="inherit" fw={700} c="var(--mantine-color-text)">
													{groupLabel}
												</Text>
												<span>{node.node}</span>
											</MetaList>
										) : (
											node.node
										)}
									</Text>
								</Table.Td>
								{rolesAsc.map((role) => {
									if (role.id === 'guest' && !node.guestAllowed) {
										return (
											<Table.Td key={role.id} ta="center">
												<Text size="xs" c="dimmed">
													—
												</Text>
											</Table.Td>
										)
									}
									const explicit = draftValueOf(role, node.node)
									const preview = previewRoleNode(
										previewModel,
										view.roles,
										role.id,
										node.node,
										category.id,
									)
									return (
										<Table.Td key={role.id} ta="center">
											<Stack gap={2} align="center">
												<Button.Group>
													<Tooltip label="允许" withArrow>
														<Button
															size="compact-xs"
															px={6}
															variant={explicit === true ? 'filled' : 'default'}
															color={explicit === true ? 'green' : undefined}
															disabled={saveBatch.isPending}
															aria-label={`${role.name} 允许 ${node.label}`}
															onClick={() => handleCellClick(role, node.node, true)}
														>
															<IconCheck size={12} />
														</Button>
													</Tooltip>
													<Tooltip label="继承（不单独设置）" withArrow>
														<Button
															size="compact-xs"
															px={6}
															variant={explicit === null ? 'light' : 'default'}
															color={explicit === null ? 'gray' : undefined}
															disabled={saveBatch.isPending}
															aria-label={`${role.name} 继承 ${node.label}`}
															onClick={() => handleCellClick(role, node.node, null)}
														>
															<IconMinus size={12} />
														</Button>
													</Tooltip>
													{(() => {
														const denyLocked =
															role.id === 'admin' && ADMIN_PROTECTED_NODES.has(node.node)
														return (
															<Tooltip
																label={
																	denyLocked ? '内置管理员不可禁止此权限，以防锁定版块管理' : '禁止'
																}
																withArrow
															>
																<Button
																	size="compact-xs"
																	px={6}
																	variant={explicit === false ? 'filled' : 'default'}
																	color={explicit === false ? 'red' : undefined}
																	disabled={saveBatch.isPending || denyLocked}
																	aria-label={`${role.name} 禁止 ${node.label}`}
																	onClick={() => handleCellClick(role, node.node, false)}
																>
																	<IconX size={12} />
																</Button>
															</Tooltip>
														)
													})()}
												</Button.Group>
												<Text size="10px" c={preview.value ? 'teal' : 'dimmed'}>
													{explicit === null
														? `继承:${preview.value ? '允许' : '禁止'}`
														: preview.value
															? '允许'
															: '禁止'}
												</Text>
											</Stack>
										</Table.Td>
									)
								})}
							</Table.Tr>
						))}
					</Table.Tbody>
				</Table>
			</Table.ScrollContainer>

			{draft.size > 0 && (
				<Paper
					withBorder
					p="xs"
					radius="sm"
					shadow="sm"
					style={{
						position: 'sticky',
						bottom: 0,
						zIndex: 10,
						backgroundColor: 'var(--mantine-color-body)',
					}}
				>
					<Group justify="space-between" wrap="wrap" gap="xs">
						<Text size="sm" fw={500}>
							有 {draft.size} 项未保存的版块权限修改
						</Text>
						<Group gap="xs">
							<Button
								size="xs"
								variant="default"
								disabled={saveBatch.isPending}
								onClick={() => setDraft(new Map())}
							>
								放弃
							</Button>
							<Button size="xs" loading={saveBatch.isPending} onClick={() => void save()}>
								保存更改
							</Button>
						</Group>
					</Group>
				</Paper>
			)}
		</Stack>
	)
}

function ScopedMembersTab({
	host,
	category,
	view,
}: {
	host: Host
	category: AdminCategory
	view: AdminRolesView
}) {
	const members = categoryMembersQuery.useQuery(category.id)
	const changeRole = setUserRole.useMutation()
	const [userId, setUserId] = useState<string | null>(null)
	const [roleId, setRoleId] = useState<string | null>(null)
	const [expiryMode, setExpiryMode] = useState<ExpiryMode>('forever')
	const [customExpiry, setCustomExpiry] = useState('')
	const [error, setError] = useState<string | null>(null)

	const byId = new Map(view.roles.map((r) => [r.id, r]))
	const assignable = view.roles.filter(
		(role) => role.id !== 'guest' && role.id !== 'member' && role.id !== 'admin',
	)

	const add = async () => {
		setError(null)
		if (userId === null || roleId === null) return
		const parsed = parseExpiryDraft(expiryMode, customExpiry)
		if (!parsed.ok) {
			setError(parsed.message)
			return
		}
		try {
			const result = await changeRole.mutateAsync({
				userId,
				roleId,
				categoryId: category.id,
				granted: true,
				expiresAt: parsed.value,
			})
			if (report(host, result, '分区角色已授予')) {
				setUserId(null)
				setExpiryMode('forever')
				setCustomExpiry('')
			}
		} catch (caught) {
			failure(host, caught)
		}
	}

	const revoke = async (
		entryUserId: string,
		displayName: string,
		entryRoleId: string,
		roleName: string,
	) => {
		const confirmed = await host.confirm({
			title: '撤销分区角色',
			message: `确定撤销「${displayName}」在「${category.name}」的「${roleName}」角色吗？`,
			confirmLabel: '撤销',
			tone: 'danger',
		})
		if (!confirmed) return
		try {
			report(
				host,
				await changeRole.mutateAsync({
					userId: entryUserId,
					roleId: entryRoleId,
					categoryId: category.id,
					granted: false,
					expiresAt: null,
				}),
				'分区角色已撤销',
			)
		} catch (caught) {
			failure(host, caught)
		}
	}

	return (
		<Stack gap="md">
			<Text size="sm" c="dimmed">
				在这里授予的角色仅对「{category.name}
				」版块生效（例如任命分区版主），不影响用户在全站其他版块的权限。
			</Text>
			<Stack gap="xs">
				<Group align="flex-end" wrap="wrap">
					<UserSearchSelect value={userId} onChange={setUserId} />
					<Select
						label="角色"
						placeholder="选择角色"
						data={assignable.map((role) => ({ value: role.id, label: role.name }))}
						value={roleId}
						onChange={setRoleId}
						w={160}
					/>
					<ExpiryPicker
						mode={expiryMode}
						custom={customExpiry}
						onModeChange={setExpiryMode}
						onCustomChange={setCustomExpiry}
					/>
					<Button
						disabled={userId === null || roleId === null}
						loading={changeRole.isPending}
						onClick={() => void add()}
					>
						添加
					</Button>
				</Group>
				{error !== null && (
					<Alert color="red" variant="light">
						{error}
					</Alert>
				)}
			</Stack>
			<Divider />
			{members.status === 'pending' ? (
				<Loader size="sm" />
			) : members.data === undefined ? (
				<Alert color="red" title="读取失败" />
			) : members.data.length === 0 ? (
				<Text size="sm" c="dimmed">
					该版块还没有分区角色成员。
				</Text>
			) : (
				<Table striped verticalSpacing="xs">
					<Table.Thead>
						<Table.Tr>
							<Table.Th>用户</Table.Th>
							<Table.Th>角色</Table.Th>
							<Table.Th>到期</Table.Th>
							<Table.Th />
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{members.data.map((member) => {
							const role = byId.get(member.roleId)
							return (
								<Table.Tr key={`${member.userId}|${member.roleId}`}>
									<Table.Td>
										<Group gap={6}>
											<Text size="sm" fw={500}>
												{member.displayName}
											</Text>
											<Text size="xs" c="dimmed" ff="monospace">
												@{member.handle}
											</Text>
										</Group>
									</Table.Td>
									<Table.Td>
										{role ? <RoleBadge role={role} /> : <Badge size="sm">{member.roleId}</Badge>}
									</Table.Td>
									<Table.Td>
										<Text size="sm">{formatTime(member.expiresAt)}</Text>
									</Table.Td>
									<Table.Td ta="right">
										<ActionIcon
											variant="subtle"
											color="red"
											aria-label="撤销"
											disabled={changeRole.isPending}
											onClick={() =>
												void revoke(
													member.userId,
													member.displayName,
													member.roleId,
													role?.name ?? member.roleId,
												)
											}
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
		</Stack>
	)
}

export function CategoryPermissionsModal({
	host,
	category,
	onClose,
}: {
	host: Host
	category: AdminCategory
	onClose: () => void
}) {
	const roles = rolesQuery.useQuery()
	const [activeTab, setActiveTab] = useState<string | null>('matrix')
	const [matrixDirty, setMatrixDirty] = useState(false)

	const confirmDiscard = async () => {
		if (!matrixDirty) return true
		return host.confirm({
			title: '放弃未保存的修改？',
			message: '版块权限矩阵中还有未保存的修改，离开后将丢失。',
			confirmLabel: '放弃',
			tone: 'danger',
		})
	}

	const handleClose = async () => {
		if (!(await confirmDiscard())) return
		onClose()
	}

	const handleTabChange = async (next: string | null) => {
		if (next === null || next === activeTab) return
		if (!(await confirmDiscard())) return
		setActiveTab(next)
	}

	return (
		<Modal
			opened
			onClose={() => void handleClose()}
			size="900px"
			title={
				<Group gap="xs">
					<IconShield size={18} />
					<Text fw={600}>「{category.name}」的版块权限</Text>
				</Group>
			}
		>
			{roles.status === 'pending' ? (
				<Loader size="sm" />
			) : roles.data === undefined ? (
				<Alert color="red" title="读取角色数据失败" />
			) : (
				<Tabs value={activeTab} onChange={(next) => void handleTabChange(next)} keepMounted={false}>
					<Tabs.List>
						<Tabs.Tab value="matrix">角色权限</Tabs.Tab>
						<Tabs.Tab value="members">
							分区角色成员{category.scopedMembers > 0 ? ` (${category.scopedMembers})` : ''}
						</Tabs.Tab>
					</Tabs.List>
					<Tabs.Panel value="matrix" pt="md">
						<MatrixTab
							host={host}
							category={category}
							view={roles.data}
							onDirtyChange={setMatrixDirty}
						/>
					</Tabs.Panel>
					<Tabs.Panel value="members" pt="md">
						<ScopedMembersTab host={host} category={category} view={roles.data} />
					</Tabs.Panel>
				</Tabs>
			)}
		</Modal>
	)
}

import {
	ActionIcon,
	Alert,
	Badge,
	Box,
	Button,
	Card,
	Collapse,
	ColorInput,
	Divider,
	Group,
	Loader,
	Modal,
	MultiSelect,
	NavLink,
	NumberInput,
	Paper,
	SegmentedControl,
	Select,
	Stack,
	Switch,
	Table,
	Tabs,
	Text,
	Textarea,
	TextInput,
	Title,
	UnstyledButton,
} from '@mantine/core'
import {
	IconChevronDown,
	IconChevronRight,
	IconClockEdit,
	IconPlus,
	IconShieldCheck,
	IconTrash,
} from '@tabler/icons-react'
import { useState, type FormEvent } from 'react'
import type {
	AdminGrant,
	AdminPermissionCheckTarget,
	AdminRoleDetail,
	AdminRoleInput,
	AdminRoleMember,
	AdminRolesView,
} from '../workbench.ts'
import {
	compileAdminModel,
	failure,
	formatTime,
	grantKey,
	parseExpiryDraft,
	presetForWeight,
	previewRoleNode,
	report,
	ROLE_COLOR_SWATCHES,
	toDateTimeLocal,
	WEIGHT_PRESETS,
	type ExpiryMode,
	type GrantOverride,
	type Host,
} from './admin-shared.ts'
import {
	checkPermission,
	createRole,
	deleteRole,
	roleMembersQuery,
	rolesQuery,
	setRoleGrantsBatch,
	setUserGrant,
	setUserRole,
	updateRole,
	userPermissionsQuery,
} from './admin.scope.ts'
import {
	ContextSelect,
	ExpiryPicker,
	NodePicker,
	RoleBadge,
	UserSearchSelect,
} from './permission-controls.tsx'

const IMPLIED = new Set(['guest', 'member'])

type GrantState = 'inherit' | 'allow' | 'deny'

const STATE_DATA = [
	{ value: 'inherit', label: '继承' },
	{ value: 'allow', label: '允许' },
	{ value: 'deny', label: '禁止' },
]

const WILDCARD_HINTS = ['thread.*', 'post.*', 'moderation.*', '*'] as const

function RoleGrantsTab({
	host,
	view,
	role,
}: {
	host: Host
	view: AdminRolesView
	role: AdminRoleDetail
}) {
	const saveBatch = setRoleGrantsBatch.useMutation()
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const [search, setSearch] = useState('')
	const [onlySet, setOnlySet] = useState(false)
	const [showAdvanced, setShowAdvanced] = useState(false)
	const [pattern, setPattern] = useState('')
	const [draft, setDraft] = useState<Map<string, GrantOverride>>(() => new Map())

	const previewModel = compileAdminModel(view, draft)
	const query = search.trim().toLowerCase()
	const known = new Set(view.groups.flatMap((group) => group.nodes.map((node) => node.node)))

	const storedOf = (node: string, ctx: string | null): boolean | null =>
		role.grants.find((g) => g.node === node && g.categoryId === ctx)?.value ?? null

	const draftValueOf = (node: string, ctx: string | null): boolean | null => {
		const key = grantKey(role.id, node, ctx)
		return draft.has(key) ? draft.get(key)!.value : storedOf(node, ctx)
	}

	const stateOf = (node: string): GrantState => {
		const val = draftValueOf(node, categoryId)
		return val === null ? 'inherit' : val ? 'allow' : 'deny'
	}

	const stage = (node: string, value: boolean | null, ctx: string | null = categoryId) => {
		const next = new Map(draft)
		const key = grantKey(role.id, node, ctx)
		if (value === storedOf(node, ctx)) next.delete(key)
		else next.set(key, { roleId: role.id, node, categoryId: ctx, value })
		setDraft(next)
	}

	// Collect wildcards/orphan grants in the active context (stored + pending draft).
	const otherGrantMap = new Map<string, boolean>()
	for (const g of role.grants) {
		if (g.categoryId === categoryId && !known.has(g.node)) {
			otherGrantMap.set(g.node, g.value)
		}
	}
	for (const item of draft.values()) {
		if (item.roleId === role.id && item.categoryId === categoryId && !known.has(item.node)) {
			if (item.value === null) otherGrantMap.delete(item.node)
			else otherGrantMap.set(item.node, item.value)
		}
	}
	const others = [...otherGrantMap.entries()].map(([node, value]) => ({ node, value }))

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
			if (report(host, result, '角色权限已保存')) setDraft(new Map())
		} catch (error) {
			failure(host, error)
		}
	}

	return (
		<Stack gap="md">
			{role.id === 'guest' && (
				<Alert color="blue" variant="light">
					游客为未登录访客，系统不允许其执行发帖、管理等写入操作，下面只列出对游客可生效的节点。
				</Alert>
			)}
			<Group align="flex-end" wrap="wrap">
				<Box miw={210}>
					<ContextSelect view={view} value={categoryId} onChange={setCategoryId} role={role} />
				</Box>
				<TextInput
					label="筛选权限"
					placeholder="输入中文名或节点…"
					value={search}
					onChange={(event) => setSearch(event.currentTarget.value)}
					style={{ flex: 1 }}
				/>
				<Switch
					mb={6}
					label="只看已设置"
					checked={onlySet}
					onChange={(event) => setOnlySet(event.currentTarget.checked)}
				/>
			</Group>

			{view.groups.map((group) => {
				const nodes = group.nodes.filter((node) => {
					if (categoryId !== null && !node.contextual) return false
					if (role.id === 'guest' && !node.guestAllowed) return false
					if (onlySet && stateOf(node.node) === 'inherit') return false
					if (query !== '') {
						const hit =
							node.label.toLowerCase().includes(query) ||
							node.node.toLowerCase().includes(query) ||
							node.description.toLowerCase().includes(query)
						if (!hit) return false
					}
					return true
				})
				if (nodes.length === 0) return null
				return (
					<Stack key={group.id} gap={4}>
						<Text fw={600} size="sm">
							{group.label}
						</Text>
						<Table verticalSpacing={6} striped highlightOnHover>
							<Table.Tbody>
								{nodes.map((node) => {
									const preview = previewRoleNode(
										previewModel,
										view.roles,
										role.id,
										node.node,
										categoryId,
									)
									return (
										<Table.Tr key={node.node}>
											<Table.Td>
												<Text size="sm" fw={500}>
													{node.label}
												</Text>
												<Text size="xs" c="dimmed" ff="monospace">
													{node.node}
												</Text>
												{node.description !== '' && (
													<Text size="xs" c="dimmed">
														{node.description}
													</Text>
												)}
											</Table.Td>
											<Table.Td w={180}>
												<Stack gap={2}>
													<Badge
														size="xs"
														variant="light"
														color={preview.value ? 'green' : 'gray'}
														w="fit-content"
													>
														{preview.value ? '实际允许' : '实际禁止'}
													</Badge>
													<Text size="xs" c="dimmed">
														{preview.sourceText}
													</Text>
												</Stack>
											</Table.Td>
											<Table.Td w={190} ta="right">
												<SegmentedControl
													size="xs"
													data={STATE_DATA}
													value={stateOf(node.node)}
													disabled={saveBatch.isPending}
													onChange={(state) =>
														stage(node.node, state === 'inherit' ? null : state === 'allow')
													}
												/>
											</Table.Td>
										</Table.Tr>
									)
								})}
							</Table.Tbody>
						</Table>
					</Stack>
				)
			})}

			<Stack gap="xs">
				<UnstyledButton onClick={() => setShowAdvanced((open) => !open)}>
					<Group gap={6}>
						{showAdvanced ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />}
						<Text size="sm" fw={500}>
							高级：通配符与其他节点{others.length > 0 ? ` (${others.length})` : ''}
						</Text>
					</Group>
				</UnstyledButton>
				<Collapse expanded={showAdvanced || others.length > 0}>
					<Paper withBorder p="sm" radius="sm">
						<Stack gap="sm">
							{others.length === 0 ? (
								<Text size="xs" c="dimmed">
									通配符如 thread.* 匹配其下所有节点，* 匹配全部；同层里精确节点优先。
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
														disabled={saveBatch.isPending}
														onClick={() => stage(grant.node, null)}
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
									size="xs"
									variant="light"
									color="green"
									disabled={saveBatch.isPending || pattern.trim() === ''}
									onClick={() => {
										stage(pattern.trim(), true)
										setPattern('')
									}}
								>
									允许
								</Button>
								<Button
									size="xs"
									variant="light"
									color="red"
									disabled={saveBatch.isPending || pattern.trim() === ''}
									onClick={() => {
										stage(pattern.trim(), false)
										setPattern('')
									}}
								>
									禁止
								</Button>
							</Group>
							<Group gap={6}>
								<Text size="xs" c="dimmed">
									常用通配：
								</Text>
								{WILDCARD_HINTS.map((hint) => (
									<Button
										key={hint}
										size="compact-xs"
										variant="subtle"
										onClick={() => setPattern(hint)}
									>
										{hint}
									</Button>
								))}
							</Group>
						</Stack>
					</Paper>
				</Collapse>
			</Stack>

			{draft.size > 0 && (
				<Paper withBorder p="xs" radius="sm">
					<Group justify="space-between">
						<Text size="sm" fw={500}>
							有 {draft.size} 项未保存修改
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
								保存修改
							</Button>
						</Group>
					</Group>
				</Paper>
			)}
		</Stack>
	)
}

function RoleMembersTab({
	host,
	view,
	role,
}: {
	host: Host
	view: AdminRolesView
	role: AdminRoleDetail
}) {
	if (IMPLIED.has(role.id)) {
		return (
			<Alert color="blue" variant="light">
				{role.id === 'guest'
					? '所有未登录访客自动属于「游客」，无需手动分配。'
					: '所有已登录的论坛账号都自动拥有「成员」基础身份，无需手动分配。'}
			</Alert>
		)
	}
	return <AssignedRoleMembers host={host} view={view} role={role} />
}

function AssignedRoleMembers({
	host,
	view,
	role,
}: {
	host: Host
	view: AdminRolesView
	role: AdminRoleDetail
}) {
	const members = roleMembersQuery.useQuery(role.id)
	const changeRole = setUserRole.useMutation()
	const [userId, setUserId] = useState<string | null>(null)
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const [expiryMode, setExpiryMode] = useState<ExpiryMode>('forever')
	const [customExpiry, setCustomExpiry] = useState('')
	const [error, setError] = useState<string | null>(null)
	const [editingExpiry, setEditingExpiry] = useState<AdminRoleMember | null>(null)
	const [editMode, setEditMode] = useState<ExpiryMode>('forever')
	const [editCustom, setEditCustom] = useState('')
	const [editError, setEditError] = useState<string | null>(null)

	const categoryName = (id: string | null) =>
		id === null ? '全局' : `版块：${view.categories.find((c) => c.id === id)?.name ?? id}`

	const add = async () => {
		setError(null)
		if (userId === null) return
		const parsed = parseExpiryDraft(expiryMode, customExpiry)
		if (!parsed.ok) {
			setError(parsed.message)
			return
		}
		try {
			const res = await changeRole.mutateAsync({
				userId,
				roleId: role.id,
				categoryId: role.id === 'admin' ? null : categoryId,
				granted: true,
				expiresAt: parsed.value,
			})
			if (report(host, res, '已添加角色成员')) {
				setUserId(null)
				setExpiryMode('forever')
				setCustomExpiry('')
			}
		} catch (caught) {
			failure(host, caught)
		}
	}

	const revoke = async (member: AdminRoleMember) => {
		try {
			report(
				host,
				await changeRole.mutateAsync({
					userId: member.userId,
					roleId: role.id,
					categoryId: member.categoryId,
					granted: false,
					expiresAt: null,
				}),
				'成员角色已撤销',
			)
		} catch (caught) {
			failure(host, caught)
		}
	}

	const openEdit = (member: AdminRoleMember) => {
		setEditingExpiry(member)
		setEditMode(member.expiresAt === null ? 'forever' : 'custom')
		setEditCustom(toDateTimeLocal(member.expiresAt))
		setEditError(null)
	}

	const saveEdit = async () => {
		if (!editingExpiry) return
		setEditError(null)
		const parsed = parseExpiryDraft(editMode, editCustom)
		if (!parsed.ok) {
			setEditError(parsed.message)
			return
		}
		try {
			const res = await changeRole.mutateAsync({
				userId: editingExpiry.userId,
				roleId: role.id,
				categoryId: editingExpiry.categoryId,
				granted: true,
				expiresAt: parsed.value,
			})
			if (report(host, res, '到期时间已更新')) setEditingExpiry(null)
		} catch (caught) {
			failure(host, caught)
		}
	}

	return (
		<Stack gap="md">
			<Stack gap="xs">
				<Group align="flex-end" wrap="wrap">
					<UserSearchSelect value={userId} onChange={setUserId} />
					{role.id !== 'admin' && (
						<Box miw={170}>
							<ContextSelect
								view={view}
								value={categoryId}
								onChange={setCategoryId}
								label="生效范围"
							/>
						</Box>
					)}
					<ExpiryPicker
						mode={expiryMode}
						custom={customExpiry}
						onModeChange={setExpiryMode}
						onCustomChange={setCustomExpiry}
					/>
					<Button
						disabled={userId === null}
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
				<Alert color="red" title="读取成员列表失败" />
			) : members.data.length === 0 ? (
				<Text size="sm" c="dimmed">
					还没有账号拥有该角色。
				</Text>
			) : (
				<Table striped verticalSpacing="xs">
					<Table.Thead>
						<Table.Tr>
							<Table.Th>用户</Table.Th>
							<Table.Th>范围</Table.Th>
							<Table.Th>到期</Table.Th>
							<Table.Th />
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{members.data.map((member) => (
							<Table.Tr key={`${member.userId}|${member.categoryId ?? ''}`}>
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
									<Badge
										variant="light"
										color={member.categoryId === null ? 'gray' : 'blue'}
										size="sm"
									>
										{categoryName(member.categoryId)}
									</Badge>
								</Table.Td>
								<Table.Td>
									<Text size="sm">{formatTime(member.expiresAt)}</Text>
								</Table.Td>
								<Table.Td ta="right">
									<Group gap={4} justify="flex-end" wrap="nowrap">
										<ActionIcon
											variant="subtle"
											aria-label="修改期限"
											disabled={changeRole.isPending}
											onClick={() => openEdit(member)}
										>
											<IconClockEdit size={16} />
										</ActionIcon>
										<ActionIcon
											variant="subtle"
											color="red"
											aria-label="撤销"
											disabled={changeRole.isPending}
											onClick={() => void revoke(member)}
										>
											<IconTrash size={16} />
										</ActionIcon>
									</Group>
								</Table.Td>
							</Table.Tr>
						))}
					</Table.Tbody>
				</Table>
			)}
			<Modal
				opened={editingExpiry !== null}
				onClose={() => setEditingExpiry(null)}
				title={editingExpiry ? `修改「${editingExpiry.displayName}」的角色期限` : '修改期限'}
			>
				<Stack gap="sm">
					<ExpiryPicker
						mode={editMode}
						custom={editCustom}
						onModeChange={setEditMode}
						onCustomChange={setEditCustom}
					/>
					{editError !== null && (
						<Alert color="red" variant="light">
							{editError}
						</Alert>
					)}
					<Group justify="flex-end">
						<Button variant="default" onClick={() => setEditingExpiry(null)}>
							取消
						</Button>
						<Button loading={changeRole.isPending} onClick={() => void saveEdit()}>
							保存
						</Button>
					</Group>
				</Stack>
			</Modal>
		</Stack>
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

function collectDescendants(roles: readonly AdminRoleDetail[], rootId: string): Set<string> {
	const result = new Set<string>([rootId])
	let changed = true
	while (changed) {
		changed = false
		for (const role of roles) {
			if (!result.has(role.id) && role.parents.some((p) => result.has(p))) {
				result.add(role.id)
				changed = true
			}
		}
	}
	return result
}

function RoleSettingsTab({
	host,
	view,
	role,
	onDeleted,
}: {
	host: Host
	view: AdminRolesView
	role: AdminRoleDetail
	onDeleted: () => void
}) {
	const update = updateRole.useMutation()
	const remove = deleteRole.useMutation()
	const [draft, setDraft] = useState<RoleDraft>(() => ({
		id: role.id,
		name: role.name,
		description: role.description,
		weight: role.weight,
		parents: [...role.parents],
		color: role.color ?? '',
		badge: role.badge,
	}))
	const [weightPreset, setWeightPreset] = useState(() => presetForWeight(role.weight))
	const builtIn = role.builtIn
	const descendants = collectDescendants(view.roles, role.id)

	const handleWeightChange = (nextWeight: number) => {
		const validParents = draft.parents.filter((parentId) => {
			const parent = view.roles.find((r) => r.id === parentId)
			return parent !== undefined && parent.weight <= nextWeight
		})
		setDraft({ ...draft, weight: nextWeight, parents: validParents })
	}

	const save = async (event: FormEvent) => {
		event.preventDefault()
		const input: AdminRoleInput = {
			id: draft.id,
			name: draft.name,
			description: draft.description,
			weight: draft.weight,
			parents: draft.parents,
			color: draft.color.trim() === '' ? null : draft.color.trim(),
			badge: draft.badge,
		}
		try {
			report(host, await update.mutateAsync({ id: role.id, input }), '角色设置已保存')
		} catch (caught) {
			failure(host, caught)
		}
	}

	const confirmDelete = async () => {
		const confirmed = await host.confirm({
			title: '删除角色',
			message: `确定删除“${role.name}”吗？持有它的账号会失去它，继承它的角色改为继承它所继承的角色。`,
			confirmLabel: '删除',
			tone: 'danger',
		})
		if (!confirmed) return
		try {
			if (report(host, await remove.mutateAsync(role.id), '角色已删除')) onDeleted()
		} catch (caught) {
			failure(host, caught)
		}
	}

	const parentOptions = view.roles
		.filter(
			(candidate) =>
				!IMPLIED.has(candidate.id) &&
				!descendants.has(candidate.id) &&
				candidate.weight <= draft.weight,
		)
		.map((candidate) => ({
			value: candidate.id,
			label: `${candidate.name} (权重 ${candidate.weight})`,
		}))

	return (
		<form onSubmit={(event) => void save(event)}>
			<Stack gap="sm">
				<TextInput
					label="名称"
					required
					value={draft.name}
					onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
				/>
				{!builtIn && (
					<>
						<Select
							label="权重层级"
							description="同一层允许多个角色共存；权重决定权限冲突与人员管理（封禁/分配角色）的上下级。"
							allowDeselect={false}
							data={[...WEIGHT_PRESETS]}
							value={weightPreset}
							onChange={(next) => {
								const choice = next ?? '100'
								setWeightPreset(choice)
								if (choice !== 'custom') handleWeightChange(Number(choice))
							}}
						/>
						{weightPreset === 'custom' && (
							<NumberInput
								label="自定义权重"
								description={`${view.weightRange.min}–${view.weightRange.max}；成员为 100，版主为 500，管理员为 1000。`}
								min={view.weightRange.min}
								max={view.weightRange.max}
								value={draft.weight}
								onChange={(value) => handleWeightChange(typeof value === 'number' ? value : 0)}
							/>
						)}
						<MultiSelect
							label="继承自"
							description="继承上级角色的全部权限，自己的显式设置优先（仅可继承权重不高于自己的角色）。"
							data={parentOptions}
							value={draft.parents}
							onChange={(parents) => setDraft({ ...draft, parents })}
						/>
					</>
				)}
				<Group grow align="flex-start">
					<ColorInput
						label="徽章颜色"
						placeholder="默认"
						format="hex"
						swatches={[...ROLE_COLOR_SWATCHES]}
						value={draft.color}
						onChange={(color) => setDraft({ ...draft, color })}
					/>
					<Switch
						mt="xl"
						label="在资料与帖子旁显示徽章"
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
				<Group justify="space-between" mt="xs">
					{!builtIn ? (
						<Button
							variant="subtle"
							color="red"
							loading={remove.isPending}
							disabled={update.isPending}
							onClick={() => void confirmDelete()}
						>
							删除角色
						</Button>
					) : (
						<span />
					)}
					<Button type="submit" loading={update.isPending} disabled={remove.isPending}>
						保存设置
					</Button>
				</Group>
			</Stack>
		</form>
	)
}

function CreateRoleModal({
	host,
	view,
	onCreated,
	onClose,
}: {
	host: Host
	view: AdminRolesView
	onCreated: (knownBefore: Set<string>, explicitId: string) => void
	onClose: () => void
}) {
	const create = createRole.useMutation()
	const [name, setName] = useState('')
	const [weightPreset, setWeightPreset] = useState('100')
	const [weight, setWeight] = useState(100)
	const [badge, setBadge] = useState(true)
	const [color, setColor] = useState('')
	const [description, setDescription] = useState('')
	const [showAdvanced, setShowAdvanced] = useState(false)
	const [customId, setCustomId] = useState('')
	const [parents, setParents] = useState<string[]>([])

	const handleWeightChange = (nextWeight: number) => {
		setWeight(nextWeight)
		setParents((prev) =>
			prev.filter((pid) => {
				const p = view.roles.find((r) => r.id === pid)
				return p !== undefined && p.weight <= nextWeight
			}),
		)
	}

	const submit = async (event: FormEvent) => {
		event.preventDefault()
		const before = new Set(view.roles.map((r) => r.id))
		const trimmedId = customId.trim()
		try {
			const result = await create.mutateAsync({
				id: trimmedId,
				name,
				description,
				weight,
				parents,
				color: color.trim() === '' ? null : color.trim(),
				badge,
			})
			if (report(host, result, '角色已创建')) {
				onCreated(before, trimmedId)
			}
		} catch (caught) {
			failure(host, caught)
		}
	}

	const parentOptions = view.roles
		.filter((candidate) => !IMPLIED.has(candidate.id) && candidate.weight <= weight)
		.map((candidate) => ({
			value: candidate.id,
			label: `${candidate.name} (权重 ${candidate.weight})`,
		}))

	return (
		<Modal opened onClose={onClose} title="新建角色">
			<form onSubmit={(event) => void submit(event)}>
				<Stack gap="sm">
					<TextInput
						label="名称"
						placeholder="例如：VIP、摄影版主、禁止发图"
						required
						value={name}
						onChange={(event) => setName(event.currentTarget.value)}
					/>
					<Select
						label="角色定位（权重层级）"
						allowDeselect={false}
						data={[...WEIGHT_PRESETS]}
						value={weightPreset}
						onChange={(next) => {
							const choice = next ?? '100'
							setWeightPreset(choice)
							if (choice !== 'custom') handleWeightChange(Number(choice))
						}}
					/>
					{weightPreset === 'custom' && (
						<NumberInput
							label="自定义权重"
							description={`${view.weightRange.min}–${view.weightRange.max}`}
							min={view.weightRange.min}
							max={view.weightRange.max}
							value={weight}
							onChange={(val) => handleWeightChange(typeof val === 'number' ? val : 100)}
						/>
					)}
					<Group grow align="flex-start">
						<ColorInput
							label="徽章颜色"
							placeholder="默认"
							format="hex"
							swatches={[...ROLE_COLOR_SWATCHES]}
							value={color}
							onChange={setColor}
						/>
						<Switch
							mt="xl"
							label="显示为徽章"
							checked={badge}
							onChange={(event) => setBadge(event.currentTarget.checked)}
						/>
					</Group>
					<Textarea
						label="说明（可选）"
						autosize
						minRows={2}
						value={description}
						onChange={(event) => setDescription(event.currentTarget.value)}
					/>
					<UnstyledButton onClick={() => setShowAdvanced((open) => !open)}>
						<Group gap={6}>
							{showAdvanced ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
							<Text size="xs" c="dimmed">
								高级选项：自定义英文标识与继承
							</Text>
						</Group>
					</UnstyledButton>
					<Collapse expanded={showAdvanced}>
						<Stack gap="xs">
							<TextInput
								label="英文标识（留空自动生成）"
								description="小写字母开头，仅含小写字母、数字和连字符，创建后不可更改。"
								value={customId}
								onChange={(event) => setCustomId(event.currentTarget.value)}
							/>
							<MultiSelect
								label="继承自"
								data={parentOptions}
								value={parents}
								onChange={setParents}
							/>
						</Stack>
					</Collapse>
					<Group justify="flex-end">
						<Button variant="default" onClick={onClose} disabled={create.isPending}>
							取消
						</Button>
						<Button type="submit" loading={create.isPending}>
							创建并配置权限
						</Button>
					</Group>
				</Stack>
			</form>
		</Modal>
	)
}

/** Interactive permission simulator for guests, users, or hypothetical role holders. */
export function PermissionSimulator({
	view,
	fixedUser,
}: {
	view: AdminRolesView
	fixedUser?: Readonly<{ id: string; displayName: string }>
}) {
	const [targetKind, setTargetKind] = useState<'user' | 'role' | 'guest'>(
		fixedUser ? 'user' : 'guest',
	)
	const [selectedUserId, setSelectedUserId] = useState<string | null>(fixedUser?.id ?? null)
	const [selectedRoleId, setSelectedRoleId] = useState<string | null>('member')
	const [node, setNode] = useState<string>('category.view')
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const check = checkPermission.useMutation()

	const effectiveKind = fixedUser ? 'user' : targetKind
	const forGuest =
		effectiveKind === 'guest' || (effectiveKind === 'role' && selectedRoleId === 'guest')

	const resolvedUserId = fixedUser?.id ?? selectedUserId
	const target: AdminPermissionCheckTarget | null =
		effectiveKind === 'guest'
			? { kind: 'guest' }
			: effectiveKind === 'user'
				? resolvedUserId !== null
					? { kind: 'user', userId: resolvedUserId }
					: null
				: selectedRoleId !== null
					? { kind: 'role', roleId: selectedRoleId }
					: null

	return (
		<Stack gap="sm">
			{!fixedUser && (
				<Group align="flex-end" wrap="wrap">
					<Box>
						<Text size="sm" fw={500} mb={4}>
							检查对象
						</Text>
						<SegmentedControl
							size="sm"
							value={targetKind}
							onChange={setTargetKind}
							data={[
								{ value: 'guest', label: '游客' },
								{ value: 'user', label: '指定用户' },
								{ value: 'role', label: '模拟角色' },
							]}
						/>
					</Box>
					{targetKind === 'user' && (
						<UserSearchSelect value={selectedUserId} onChange={setSelectedUserId} />
					)}
					{targetKind === 'role' && (
						<Select
							label="模拟持有角色"
							allowDeselect={false}
							data={view.roles.map((r) => ({ value: r.id, label: r.name }))}
							value={selectedRoleId}
							onChange={setSelectedRoleId}
							style={{ flex: 1 }}
						/>
					)}
				</Group>
			)}
			<Group align="flex-end" wrap="wrap">
				<NodePicker
					groups={view.groups}
					value={node}
					onChange={setNode}
					categoryId={categoryId}
					forGuest={forGuest}
				/>
				<ContextSelect view={view} value={categoryId} onChange={setCategoryId} label="检查范围" />
				<Button
					variant="light"
					leftSection={<IconShieldCheck size={16} />}
					disabled={target === null || node.trim() === ''}
					loading={check.isPending}
					onClick={() => target && check.mutate({ target, node: node.trim(), categoryId })}
				>
					运行检查
				</Button>
			</Group>
			{check.data && (
				<Stack gap="xs">
					<Alert
						color={check.data.allowed ? 'green' : 'red'}
						variant="light"
						title={check.data.allowed ? '允许执行' : '拒绝执行'}
					>
						{check.data.reason}
					</Alert>
					{check.data.trace.length > 0 && (
						<Table verticalSpacing={4} striped>
							<Table.Thead>
								<Table.Tr>
									<Table.Th>裁决层</Table.Th>
									<Table.Th>命中规则</Table.Th>
									<Table.Th>规则结果</Table.Th>
									<Table.Th>状态</Table.Th>
								</Table.Tr>
							</Table.Thead>
							<Table.Tbody>
								{check.data.trace.map((step) => (
									<Table.Tr
										key={`${step.tier}|${step.label}|${String(step.value)}|${String(step.decided)}`}
									>
										<Table.Td>
											<Text size="xs" c="dimmed">
												{step.tier}
											</Text>
										</Table.Td>
										<Table.Td>
											<Text size="sm">{step.label}</Text>
										</Table.Td>
										<Table.Td>
											<Badge size="xs" variant="light" color={step.value ? 'green' : 'red'}>
												{step.value ? '允许' : '禁止'}
											</Badge>
										</Table.Td>
										<Table.Td>
											{step.decided ? (
												<Badge size="xs" variant="filled" color="blue">
													最终决定
												</Badge>
											) : (
												<Text size="xs" c="dimmed">
													已被上层覆盖
												</Text>
											)}
										</Table.Td>
									</Table.Tr>
								))}
							</Table.Tbody>
						</Table>
					)}
				</Stack>
			)}
		</Stack>
	)
}

export function RolesPanel({ host }: { host: Host }) {
	const roles = rolesQuery.useQuery()
	const [panelMode, setPanelMode] = useState<'roles' | 'check'>('roles')
	const [selectedId, setSelectedId] = useState<string | null>(null)
	const [subTab, setSubTab] = useState<string | null>('grants')
	const [creating, setCreating] = useState(false)
	const [detectNew, setDetectNew] = useState<Set<string> | null>(null)

	if (roles.status === 'pending') return <Loader size="sm" />
	if (roles.data === undefined) return <Alert color="red" title="读取失败" />
	const view = roles.data

	let activeRoleId = selectedId
	if (detectNew !== null) {
		const added = view.roles.find((r) => !detectNew.has(r.id))
		if (added) {
			activeRoleId = added.id
		}
	}
	const selectedRole = view.roles.find((r) => r.id === activeRoleId) ?? view.roles[0] ?? null

	const handleCreated = (knownBefore: Set<string>, explicitId: string) => {
		setCreating(false)
		setSubTab('grants')
		if (explicitId !== '') {
			setSelectedId(explicitId)
			setDetectNew(null)
		} else {
			setDetectNew(knownBefore)
		}
	}

	return (
		<Stack gap="md">
			<Group justify="space-between" align="center" wrap="wrap">
				<SegmentedControl
					value={panelMode}
					onChange={setPanelMode}
					data={[
						{ value: 'roles', label: '角色管理' },
						{ value: 'check', label: '权限模拟器' },
					]}
				/>
				<Text size="xs" c="dimmed">
					裁决顺序：账号直接授权 → 版块覆盖（分区角色/全局角色 → 成员/游客） → 全局权限 → 默认值
				</Text>
			</Group>

			{panelMode === 'check' ? (
				<Card withBorder padding="md">
					<Stack gap="xs">
						<Title order={5}>权限模拟器</Title>
						<PermissionSimulator view={view} />
					</Stack>
				</Card>
			) : (
				<Group align="flex-start" wrap="nowrap" gap="md">
					<Paper withBorder p="xs" w={240} style={{ flexShrink: 0 }}>
						<Stack gap="xs">
							<Button
								size="xs"
								leftSection={<IconPlus size={14} />}
								onClick={() => setCreating(true)}
							>
								新建角色
							</Button>
							<Divider />
							<Stack gap={2}>
								{view.roles.map((role) => (
									<NavLink
										key={role.id}
										active={selectedRole?.id === role.id}
										onClick={() => {
											setDetectNew(null)
											setSelectedId(role.id)
										}}
										label={
											<Group gap={6} wrap="nowrap">
												<RoleBadge role={role} />
												{role.builtIn && (
													<Text size="10px" c="dimmed">
														内置
													</Text>
												)}
											</Group>
										}
										description={
											role.id === 'guest'
												? `未登录访客 · ${role.grants.length} 项`
												: role.id === 'member'
													? `所有账号 · ${role.grants.length} 项`
													: `${role.memberCount} 人 · ${role.grants.length} 项`
										}
									/>
								))}
							</Stack>
						</Stack>
					</Paper>

					<Box style={{ flex: 1, minWidth: 0 }}>
						{selectedRole ? (
							<Card withBorder padding="md" key={selectedRole.id}>
								<Stack gap="md">
									<Group justify="space-between" align="flex-start" wrap="wrap">
										<Stack gap={2}>
											<Group gap="xs">
												<RoleBadge role={selectedRole} />
												<Badge variant="outline" color="gray" size="xs" ff="monospace">
													{selectedRole.id}
												</Badge>
												<Text size="xs" c="dimmed">
													权重 {selectedRole.weight}
												</Text>
											</Group>
											{selectedRole.description !== '' && (
												<Text size="xs" c="dimmed">
													{selectedRole.description}
												</Text>
											)}
										</Stack>
									</Group>

									<Tabs value={subTab} onChange={setSubTab} keepMounted={false}>
										<Tabs.List>
											<Tabs.Tab value="grants">权限设置</Tabs.Tab>
											<Tabs.Tab value="members">
												成员
												{!IMPLIED.has(selectedRole.id) ? ` (${selectedRole.memberCount})` : ''}
											</Tabs.Tab>
											<Tabs.Tab value="settings">基本信息</Tabs.Tab>
										</Tabs.List>
										<Tabs.Panel value="grants" pt="md">
											<RoleGrantsTab host={host} view={view} role={selectedRole} />
										</Tabs.Panel>
										<Tabs.Panel value="members" pt="md">
											<RoleMembersTab host={host} view={view} role={selectedRole} />
										</Tabs.Panel>
										<Tabs.Panel value="settings" pt="md">
											<RoleSettingsTab
												host={host}
												view={view}
												role={selectedRole}
												onDeleted={() => setSelectedId(null)}
											/>
										</Tabs.Panel>
									</Tabs>
								</Stack>
							</Card>
						) : (
							<Text size="sm" c="dimmed">
								请选择左侧角色。
							</Text>
						)}
					</Box>
				</Group>
			)}

			{creating && (
				<CreateRoleModal
					host={host}
					view={view}
					onCreated={handleCreated}
					onClose={() => setCreating(false)}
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
		const assignable = view.roles.filter((role) => !IMPLIED.has(role.id))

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
													onClick={() => void assign(false, entry.roleId, entry.categoryId, null)}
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
												onClick={() => void grant(entry.node, entry.categoryId, null, null)}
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
						{role ? role.name : entry.roleId} · {catName}
					</Badge>
				)
			})}
		</Group>
	)
}

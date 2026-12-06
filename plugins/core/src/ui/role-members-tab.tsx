import {
	ActionIcon,
	Alert,
	Badge,
	Box,
	Button,
	Divider,
	Group,
	Loader,
	Modal,
	Stack,
	Table,
	Text,
} from '@mantine/core'
import { IconClockEdit, IconTrash } from '@tabler/icons-react'
import { useState } from 'react'
import type { AdminRoleDetail, AdminRoleMember, AdminRolesView } from '../workbench.ts'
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
import { roleMembersQuery, setUserRole } from './admin.scope.ts'
import { ContextSelect, ExpiryPicker, UserSearchSelect } from './permission-controls.tsx'

export function RoleMembersTab({
	host,
	view,
	role,
}: {
	host: Host
	view: AdminRolesView
	role: AdminRoleDetail
}) {
	if (IMPLIED_ROLES.has(role.id)) {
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
		const confirmed = await host.confirm({
			title: '撤销角色成员',
			message: `确定撤销「${member.displayName}」的「${role.name}」角色吗？`,
			confirmLabel: '撤销',
			tone: 'danger',
		})
		if (!confirmed) return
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

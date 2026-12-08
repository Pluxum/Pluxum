import {
	Alert,
	Badge,
	Box,
	Button,
	Card,
	Divider,
	Group,
	Loader,
	NavLink,
	Paper,
	SegmentedControl,
	Stack,
	Tabs,
	Text,
	Title,
} from '@mantine/core'
import { IconPlus } from '@tabler/icons-react'
import { useState } from 'react'
import type { Host } from './admin-shared.ts'
import { IMPLIED_ROLES } from './admin-shared.ts'
import { rolesQuery } from './admin.scope.ts'
import { MetaItem, MetaList, RoleBadge } from './permission-controls.tsx'
import { PermissionSimulator } from './permission-simulator.tsx'
import { RoleGrantsTab } from './role-grants-tab.tsx'
import { RoleMembersTab } from './role-members-tab.tsx'
import { CreateRoleModal, RoleSettingsTab } from './role-settings-tab.tsx'

export { PermissionSimulator } from './permission-simulator.tsx'
export { RoleBadges, UserPermissionsButton } from './user-permissions-modal.tsx'

export function RolesPanel({ host }: { host: Host }) {
	const roles = rolesQuery.useQuery()
	const [panelMode, setPanelMode] = useState<'roles' | 'check'>('roles')
	const [selectedId, setSelectedId] = useState<string | null>(null)
	const [subTab, setSubTab] = useState<string | null>('grants')
	const [creating, setCreating] = useState(false)
	const [detectNew, setDetectNew] = useState<Set<string> | null>(null)
	const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false)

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

	const confirmLeaveIfDirty = async () => {
		if (!hasUnsavedChanges) return true
		return host.confirm({
			title: '放弃未保存的修改？',
			message: '当前页面还有未保存的权限或设置修改，切换后将丢失。',
			confirmLabel: '放弃并切换',
			tone: 'danger',
		})
	}

	const switchPanelMode = async (next: string) => {
		if (next !== 'roles' && next !== 'check') return
		if (next === panelMode) return
		if (!(await confirmLeaveIfDirty())) return
		setPanelMode(next)
	}

	const switchRole = async (id: string) => {
		if (id === selectedRole?.id) return
		if (!(await confirmLeaveIfDirty())) return
		setDetectNew(null)
		setSelectedId(id)
	}

	const switchSubTab = async (next: string | null) => {
		if (next === null || next === subTab) return
		if (!(await confirmLeaveIfDirty())) return
		setSubTab(next)
	}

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
					onChange={(next) => void switchPanelMode(next)}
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
				<Group align="flex-start" wrap="wrap" gap="md">
					<Paper withBorder p="xs" style={{ flex: '0 0 240px', maxWidth: '100%' }}>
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
										onClick={() => void switchRole(role.id)}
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
											<MetaList>
												<MetaItem>
													{role.id === 'guest'
														? '未登录访客'
														: role.id === 'member'
															? '所有账号'
															: `${role.memberCount} 人`}
												</MetaItem>
												<MetaItem tone="tertiary">{role.grants.length} 项</MetaItem>
											</MetaList>
										}
									/>
								))}
							</Stack>
						</Stack>
					</Paper>

					<Box style={{ flex: '1 1 520px', minWidth: 0 }}>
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

									<Tabs
										value={subTab}
										onChange={(next) => void switchSubTab(next)}
										keepMounted={false}
									>
										<Tabs.List>
											<Tabs.Tab value="grants">权限设置</Tabs.Tab>
											<Tabs.Tab value="members">
												成员
												{!IMPLIED_ROLES.has(selectedRole.id)
													? ` (${selectedRole.memberCount})`
													: ''}
											</Tabs.Tab>
											<Tabs.Tab value="settings">基本信息</Tabs.Tab>
										</Tabs.List>
										<Tabs.Panel value="grants" pt="md">
											<RoleGrantsTab
												host={host}
												view={view}
												role={selectedRole}
												onDirtyChange={setHasUnsavedChanges}
											/>
										</Tabs.Panel>
										<Tabs.Panel value="members" pt="md">
											<RoleMembersTab host={host} view={view} role={selectedRole} />
										</Tabs.Panel>
										<Tabs.Panel value="settings" pt="md">
											<RoleSettingsTab
												host={host}
												view={view}
												role={selectedRole}
												onDirtyChange={setHasUnsavedChanges}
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

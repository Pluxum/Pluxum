import {
	Alert,
	Badge,
	Box,
	Button,
	Group,
	SegmentedControl,
	Select,
	Stack,
	Table,
	Text,
} from '@mantine/core'
import { IconShieldCheck } from '@tabler/icons-react'
import { useState } from 'react'
import type { AdminPermissionCheckTarget, AdminRolesView } from '../workbench.ts'
import { checkPermission } from './admin.scope.ts'
import {
	ContextSelect,
	MetaItem,
	MetaList,
	NodePicker,
	UserSearchSelect,
} from './permission-controls.tsx'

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
	const [lastChecked, setLastChecked] = useState<Readonly<{
		targetLabel: string
		nodeLabel: string
		scopeLabel: string
	}> | null>(null)
	const check = checkPermission.useMutation()

	const clearResult = () => {
		check.reset()
		setLastChecked(null)
	}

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

	const runCheck = () => {
		if (target === null || node.trim() === '') return
		const trimmedNode = node.trim()
		const nodeDef = view.groups.flatMap((g) => g.nodes).find((item) => item.node === trimmedNode)
		const targetLabel =
			target.kind === 'guest'
				? '游客'
				: target.kind === 'user'
					? (fixedUser?.displayName ?? `用户 ${target.userId}`)
					: `角色：${view.roles.find((r) => r.id === target.roleId)?.name ?? target.roleId}`
		const scopeLabel =
			categoryId === null
				? '全局'
				: `版块：${view.categories.find((c) => c.id === categoryId)?.name ?? categoryId}`
		setLastChecked({
			targetLabel,
			nodeLabel: nodeDef ? `${nodeDef.label} (${trimmedNode})` : trimmedNode,
			scopeLabel,
		})
		check.mutate({ target, node: trimmedNode, categoryId })
	}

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
							onChange={(next) => {
								if (next === 'guest' || next === 'user' || next === 'role') {
									setTargetKind(next)
									clearResult()
								}
							}}
							data={[
								{ value: 'guest', label: '游客' },
								{ value: 'user', label: '指定用户' },
								{ value: 'role', label: '模拟角色' },
							]}
						/>
					</Box>
					{targetKind === 'user' && (
						<UserSearchSelect
							value={selectedUserId}
							onChange={(next) => {
								setSelectedUserId(next)
								clearResult()
							}}
						/>
					)}
					{targetKind === 'role' && (
						<Select
							label="模拟持有角色"
							allowDeselect={false}
							data={view.roles.map((r) => ({ value: r.id, label: r.name }))}
							value={selectedRoleId}
							onChange={(next) => {
								setSelectedRoleId(next)
								clearResult()
							}}
							style={{ flex: 1 }}
						/>
					)}
				</Group>
			)}
			<Group align="flex-end" wrap="wrap">
				<NodePicker
					groups={view.groups}
					value={node}
					onChange={(next) => {
						setNode(next)
						clearResult()
					}}
					categoryId={categoryId}
					forGuest={forGuest}
				/>
				<ContextSelect
					view={view}
					value={categoryId}
					onChange={(next) => {
						setCategoryId(next)
						clearResult()
					}}
					label="检查范围"
				/>
				<Button
					variant="light"
					leftSection={<IconShieldCheck size={16} />}
					disabled={target === null || node.trim() === ''}
					loading={check.isPending}
					onClick={runCheck}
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
						<Stack gap={4}>
							<Text size="sm">{check.data.reason}</Text>
							{lastChecked !== null && (
								<Text size="xs" c="dimmed" component="div">
									<MetaList>
										<MetaItem tone="primary">{lastChecked.targetLabel}</MetaItem>
										<MetaItem>{lastChecked.nodeLabel}</MetaItem>
										<MetaItem tone="tertiary">{lastChecked.scopeLabel}</MetaItem>
									</MetaList>
								</Text>
							)}
						</Stack>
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

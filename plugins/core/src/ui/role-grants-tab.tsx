import {
	ActionIcon,
	Alert,
	Badge,
	Box,
	Button,
	Collapse,
	Group,
	Paper,
	SegmentedControl,
	Stack,
	Switch,
	Table,
	Text,
	TextInput,
	Tooltip,
	UnstyledButton,
} from '@mantine/core'
import { IconChevronDown, IconChevronRight, IconTrash } from '@tabler/icons-react'
import { useEffect, useState } from 'react'
import type { AdminRoleDetail, AdminRolesView } from '../workbench.ts'
import {
	ADMIN_PROTECTED_NODES,
	compileAdminModel,
	failure,
	grantKey,
	previewRoleNode,
	report,
	type GrantOverride,
	type Host,
} from './admin-shared.ts'
import { setRoleGrantsBatch } from './admin.scope.ts'
import { ContextSelect } from './permission-controls.tsx'

type GrantState = 'inherit' | 'allow' | 'deny'

const STATE_DATA = [
	{ value: 'inherit', label: '继承' },
	{ value: 'allow', label: '允许' },
	{ value: 'deny', label: '禁止' },
]

const WILDCARD_HINTS = ['thread.*', 'post.*', 'moderation.*', '*'] as const

export function RoleGrantsTab({
	host,
	view,
	role,
	onDirtyChange,
}: {
	host: Host
	view: AdminRolesView
	role: AdminRoleDetail
	onDirtyChange?: (dirty: boolean) => void
}) {
	const saveBatch = setRoleGrantsBatch.useMutation()
	const [categoryId, setCategoryId] = useState<string | null>(null)
	const [search, setSearch] = useState('')
	const [onlySet, setOnlySet] = useState(false)
	const [showAdvanced, setShowAdvanced] = useState(false)
	const [pattern, setPattern] = useState('')
	const [draft, setDraft] = useState<Map<string, GrantOverride>>(() => new Map())

	useEffect(() => {
		onDirtyChange?.(draft.size > 0)
		return () => onDirtyChange?.(false)
	}, [draft.size, onDirtyChange])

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

	const scopeEditCount = [...draft.values()].filter((item) => item.categoryId === categoryId).length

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
									const denyLocked = role.id === 'admin' && ADMIN_PROTECTED_NODES.has(node.node)
									const control = (
										<SegmentedControl
											size="xs"
											data={STATE_DATA.map((item) =>
												item.value === 'deny' && denyLocked ? { ...item, disabled: true } : item,
											)}
											value={stateOf(node.node)}
											disabled={saveBatch.isPending}
											onChange={(state) => {
												if (state === 'deny' && denyLocked) return
												stage(node.node, state === 'inherit' ? null : state === 'allow')
											}}
										/>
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
												{denyLocked ? (
													<Tooltip
														label="内置管理员不可禁止核心管理或查看权限，以防锁定后台"
														withArrow
													>
														<Box display="inline-block">{control}</Box>
													</Tooltip>
												) : (
													control
												)}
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
								<Tooltip
									disabled={!(role.id === 'admin' && ADMIN_PROTECTED_NODES.has(pattern.trim()))}
									label="内置管理员不可禁止核心管理或查看权限，以防锁定后台"
									withArrow
								>
									<Button
										size="xs"
										variant="light"
										color="red"
										disabled={
											saveBatch.isPending ||
											pattern.trim() === '' ||
											(role.id === 'admin' && ADMIN_PROTECTED_NODES.has(pattern.trim()))
										}
										onClick={() => {
											stage(pattern.trim(), false)
											setPattern('')
										}}
									>
										禁止
									</Button>
								</Tooltip>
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
							{scopeEditCount !== draft.size
								? `有 ${draft.size} 项未保存修改（当前范围 ${scopeEditCount} 项）`
								: `有 ${draft.size} 项未保存修改`}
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

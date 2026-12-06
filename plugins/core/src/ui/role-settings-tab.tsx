import {
	Button,
	Collapse,
	ColorInput,
	Group,
	Modal,
	MultiSelect,
	NumberInput,
	Select,
	Stack,
	Switch,
	Text,
	Textarea,
	TextInput,
	UnstyledButton,
} from '@mantine/core'
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react'
import { useEffect, useState, type FormEvent } from 'react'
import type { AdminRoleDetail, AdminRoleInput, AdminRolesView } from '../workbench.ts'
import {
	failure,
	IMPLIED_ROLES,
	presetForWeight,
	report,
	ROLE_COLOR_SWATCHES,
	WEIGHT_PRESETS,
	type Host,
} from './admin-shared.ts'
import { createRole, deleteRole, updateRole } from './admin.scope.ts'

type RoleDraft = {
	id: string
	name: string
	description: string
	weight: number
	parents: string[]
	color: string
	badge: boolean
}

function sameParents(left: readonly string[], right: readonly string[]): boolean {
	if (left.length !== right.length) return false
	return left.every((item) => right.includes(item))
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

export function RoleSettingsTab({
	host,
	view,
	role,
	onDeleted,
	onDirtyChange,
}: {
	host: Host
	view: AdminRolesView
	role: AdminRoleDetail
	onDeleted: () => void
	onDirtyChange?: (dirty: boolean) => void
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

	const isDirty =
		draft.name !== role.name ||
		draft.description !== role.description ||
		draft.weight !== role.weight ||
		draft.color.trim() !== (role.color ?? '').trim() ||
		draft.badge !== role.badge ||
		!sameParents(draft.parents, role.parents)

	useEffect(() => {
		onDirtyChange?.(isDirty)
		return () => onDirtyChange?.(false)
	}, [isDirty, onDirtyChange])

	const resetDraft = () => {
		setDraft({
			id: role.id,
			name: role.name,
			description: role.description,
			weight: role.weight,
			parents: [...role.parents],
			color: role.color ?? '',
			badge: role.badge,
		})
		setWeightPreset(presetForWeight(role.weight))
	}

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
				!IMPLIED_ROLES.has(candidate.id) &&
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
					<Group gap="xs">
						{isDirty && (
							<Button
								variant="default"
								disabled={update.isPending || remove.isPending}
								onClick={resetDraft}
							>
								重置
							</Button>
						)}
						<Button
							type="submit"
							loading={update.isPending}
							disabled={!isDirty || remove.isPending}
						>
							保存设置
						</Button>
					</Group>
				</Group>
			</Stack>
		</form>
	)
}

export function CreateRoleModal({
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
		.filter((candidate) => !IMPLIED_ROLES.has(candidate.id) && candidate.weight <= weight)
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

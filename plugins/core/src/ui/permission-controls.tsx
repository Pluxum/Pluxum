import { Badge, Group, Select, Text, TextInput } from '@mantine/core'
import { useEffect, useState, type ReactNode } from 'react'
import type { AdminPermissionGroup, AdminRoleDetail, AdminRolesView } from '../workbench.ts'
import { EXPIRY_OPTIONS, type ExpiryMode } from './admin-shared.ts'
import { usersQuery } from './admin.scope.ts'

const GLOBAL = '__global__'

/**
 * Facts about one thing in a row (role, scope, count), told apart by spacing and tone instead of
 * separator glyphs. Spans, so it fits in text, badges and descriptions.
 */
export function MetaList({ children }: { children: ReactNode }) {
	return (
		<Group component="span" gap={10} wrap="wrap" style={{ display: 'inline-flex' }}>
			{children}
		</Group>
	)
}

/** One fact in a `MetaList`: `primary` is bold, `tertiary` (times, counts) dimmed and smaller. */
export function MetaItem({
	tone = 'secondary',
	children,
}: {
	tone?: 'primary' | 'secondary' | 'tertiary'
	children: ReactNode
}) {
	if (tone === 'primary') {
		return (
			<Text span inherit fw={700} c="var(--mantine-color-text)">
				{children}
			</Text>
		)
	}
	if (tone === 'tertiary') {
		return (
			<Text span inherit c="dimmed" fz="0.9em" style={{ fontVariantNumeric: 'tabular-nums' }}>
				{children}
			</Text>
		)
	}
	return (
		<Text span inherit>
			{children}
		</Text>
	)
}

export function RoleBadge({ role }: { role: Pick<AdminRoleDetail, 'name' | 'color'> }) {
	return (
		<Badge
			variant="default"
			size="sm"
			leftSection={
				role.color ? (
					<span
						style={{
							display: 'inline-block',
							width: 7,
							height: 7,
							borderRadius: '50%',
							backgroundColor: role.color,
						}}
					/>
				) : undefined
			}
		>
			{role.name}
		</Badge>
	)
}

export function ExpiryPicker({
	mode,
	custom,
	onModeChange,
	onCustomChange,
	label = '期限',
}: {
	mode: ExpiryMode
	custom: string
	onModeChange: (mode: ExpiryMode) => void
	onCustomChange: (custom: string) => void
	label?: string
}) {
	return (
		<Group gap="xs" align="flex-end" wrap="nowrap">
			<Select
				label={label}
				allowDeselect={false}
				data={EXPIRY_OPTIONS}
				value={mode}
				onChange={(next) => onModeChange(next ?? 'forever')}
				w={130}
			/>
			{mode === 'custom' && (
				<TextInput
					label="到期时间"
					type="datetime-local"
					value={custom}
					onChange={(event) => onCustomChange(event.currentTarget.value)}
					w={205}
				/>
			)}
		</Group>
	)
}

/** Global or one category: where a grant or scoped role applies. */
export function ContextSelect({
	view,
	value,
	onChange,
	label = '生效范围',
	role,
}: {
	view: AdminRolesView
	value: string | null
	onChange: (categoryId: string | null) => void
	label?: string
	/** When provided, shows how many explicit grants `role` has in each category. */
	role?: AdminRoleDetail | null
}) {
	const counts = new Map<string | null, number>()
	if (role) {
		for (const grant of role.grants) {
			counts.set(grant.categoryId, (counts.get(grant.categoryId) ?? 0) + 1)
		}
	}
	const globalCount = counts.get(null) ?? 0
	return (
		<Select
			label={label}
			allowDeselect={false}
			value={value ?? GLOBAL}
			onChange={(next) => onChange(next === null || next === GLOBAL ? null : next)}
			data={[
				{
					value: GLOBAL,
					label: role && globalCount > 0 ? `全局（${globalCount} 项）` : '全局',
				},
				...view.categories.map((category) => {
					const count = counts.get(category.id) ?? 0
					return {
						value: category.id,
						label:
							role && count > 0
								? `版块：${category.name}（${count} 项）`
								: `版块：${category.name}`,
					}
				}),
			]}
		/>
	)
}

/** Searchable grouped Chinese node picker, auto-filtered by context and guest eligibility. */
export function NodePicker({
	groups,
	value,
	onChange,
	categoryId = null,
	forGuest = false,
	label = '权限节点',
	placeholder = '搜索中文名称或节点标识…',
}: {
	groups: readonly AdminPermissionGroup[]
	value: string | null
	onChange: (node: string) => void
	categoryId?: string | null
	forGuest?: boolean
	label?: string
	placeholder?: string
}) {
	const data = groups
		.map((group) => ({
			group: group.label,
			items: group.nodes
				.filter(
					(node) => (categoryId === null || node.contextual) && (!forGuest || node.guestAllowed),
				)
				.map((node) => ({
					value: node.node,
					label: `${node.label} (${node.node})`,
				})),
		}))
		.filter((group) => group.items.length > 0)

	return (
		<Select
			label={label}
			placeholder={placeholder}
			searchable
			nothingFoundMessage="没有匹配的权限节点"
			data={data}
			value={value}
			onChange={(next) => {
				if (next !== null) onChange(next)
			}}
			style={{ flex: 1 }}
		/>
	)
}

/** Searchable user picker backed by `usersQuery`. */
export function UserSearchSelect({
	value,
	onChange,
	label = '选择用户',
	placeholder = '输入昵称或用户名搜索…',
}: {
	value: string | null
	onChange: (userId: string | null) => void
	label?: string
	placeholder?: string
}) {
	const [search, setSearch] = useState('')
	const [debounced, setDebounced] = useState('')
	const [remembered, setRemembered] = useState<Readonly<{ value: string; label: string }> | null>(
		null,
	)

	useEffect(() => {
		const timer = setTimeout(() => setDebounced(search.trim()), 200)
		return () => clearTimeout(timer)
	}, [search])

	const users = usersQuery.useQuery({ query: debounced, page: 1, roleId: null })
	const items = (users.data?.items ?? []).map((user) => ({
		value: user.id,
		label: `${user.displayName} (@${user.handle})`,
	}))
	const data =
		remembered &&
		value === remembered.value &&
		!items.some((item) => item.value === remembered.value)
			? [remembered, ...items]
			: items

	return (
		<Select
			label={label}
			placeholder={placeholder}
			searchable
			clearable
			searchValue={search}
			onSearchChange={setSearch}
			nothingFoundMessage={users.isPending ? '搜索中…' : '没有找到用户'}
			data={data}
			value={value}
			onChange={(next) => {
				const found = data.find((item) => item.value === next) ?? null
				setRemembered(found)
				onChange(next)
			}}
			rightSection={
				users.isPending ? (
					<Text size="xs" c="dimmed">
						…
					</Text>
				) : undefined
			}
			style={{ flex: 1 }}
		/>
	)
}

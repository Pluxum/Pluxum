import type { AdminRolesDto, AdminUserDto, AdminUserPageDto } from '@pluxum/domain'
import { ComboBox, Input, ListBox } from '@heroui/react'
import { useLingui } from '@lingui/react/macro'
import { useDebouncedValue } from '@tanstack/react-pacer'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import type { Expiry } from '../../lib/admin'
import { permissionGroupLabel, permissionNodeLabel } from '../../lib/permission-labels'
import { localizedCategoryName } from './localized-fields'
import { getForumJson } from '@pluxum/ui'
import { NativeSelect } from '@pluxum/ui'

export type PickedUser = Pick<AdminUserDto, 'id' | 'handle' | 'displayName'>

/** Finds one account by name or handle. */
export function UserPicker({
	picked,
	onPick,
	className,
}: {
	picked: PickedUser | null
	onPick: (user: PickedUser | null) => void
	className?: string
}) {
	const { t } = useLingui()
	const [text, setText] = useState(picked?.displayName ?? '')
	// A form that resets its pick empties the field too.
	const [seen, setSeen] = useState(picked)
	if (seen !== picked) {
		setSeen(picked)
		if (picked === null && seen !== null && text === seen.displayName) setText('')
	}
	const typed = picked !== null && text === picked.displayName ? '' : text.trim()
	const [query] = useDebouncedValue(typed, { wait: 150 })
	const found = useQuery({
		queryKey: ['admin', 'user-search', query],
		queryFn: ({ signal }) =>
			getForumJson<AdminUserPageDto>(
				`/admin/users${query === '' ? '' : `?query=${encodeURIComponent(query)}`}`,
				signal,
			),
		placeholderData: keepPreviousData,
	})
	const items = found.data?.items ?? []

	return (
		<ComboBox
			aria-label={t`用户`}
			className={className}
			items={items}
			inputValue={text}
			onInputChange={(next) => {
				setText(next)
				if (picked !== null && next !== picked.displayName) onPick(null)
			}}
			selectedKey={picked?.id ?? null}
			onSelectionChange={(key) => {
				const user = items.find((item) => item.id === key)
				if (user === undefined) return
				setText(user.displayName)
				onPick(user)
			}}
			allowsEmptyCollection
			menuTrigger="focus"
		>
			<Input placeholder={t`搜索用户`} className="w-full flex-none" />
			<ComboBox.Popover>
				<ListBox
					items={items}
					renderEmptyState={() => (
						<p className="text-ink-weak px-3 py-2 text-meta">
							{found.isFetching
								? t`搜索中…`
								: found.isError
									? t`搜索失败，请稍后重试`
									: t`没有找到`}
						</p>
					)}
				>
					{(user: AdminUserDto) => (
						<ListBox.Item id={user.id} textValue={user.displayName}>
							<span className="text-ink-strong truncate">{user.displayName}</span>
							<span className="text-ink-faint truncate text-meta">@{user.handle}</span>
						</ListBox.Item>
					)}
				</ListBox>
			</ComboBox.Popover>
		</ComboBox>
	)
}

const withCount = (name: string, count: number | undefined) =>
	count === undefined ? name : `${name}（${count}）`

/** The whole site or one category: where a grant or a role applies. */
export function ScopeSelect({
	categories,
	value,
	onChange,
	counts,
	className,
	label,
}: {
	categories: AdminRolesDto['categories']
	value: string | null
	onChange: (categoryId: string | null) => void
	/** Grants already set per scope, shown beside its name. */
	counts?: ReadonlyMap<string | null, number>
	className?: string
	label?: string
}) {
	const { t, i18n } = useLingui()
	return (
		<NativeSelect
			aria-label={label ?? t`范围`}
			className={className}
			value={value ?? ''}
			onChange={(event) => onChange(event.currentTarget.value || null)}
		>
			<option value="">{withCount(t`全站`, counts?.get(null))}</option>
			{categories.map((category) => (
				<option key={category.id} value={category.id}>
					{withCount(localizedCategoryName(category, i18n.locale), counts?.get(category.id))}
				</option>
			))}
		</NativeSelect>
	)
}

export function ExpiryPicker({
	value,
	onChange,
}: {
	value: Expiry
	onChange: (next: Expiry) => void
}) {
	const { t } = useLingui()
	const days = (count: number) => t`${count} 天`
	return (
		<>
			<NativeSelect
				aria-label={t`期限`}
				className="w-28"
				value={value.mode}
				onChange={(event) => {
					// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the options below
					onChange({ ...value, mode: event.currentTarget.value as Expiry['mode'] })
				}}
			>
				<option value="0">{t`永久`}</option>
				<option value="1">{days(1)}</option>
				<option value="7">{days(7)}</option>
				<option value="30">{days(30)}</option>
				<option value="90">{days(90)}</option>
				<option value="custom">{t`指定时间`}</option>
			</NativeSelect>
			{value.mode === 'custom' && (
				<input
					type="datetime-local"
					aria-label={t`到期时间`}
					className="input"
					value={value.at}
					onChange={(event) => onChange({ ...value, at: event.currentTarget.value })}
				/>
			)}
		</>
	)
}

/** A registered node, grouped as the plugins declare them. `''` is none yet. */
export function NodeSelect({
	groups,
	value,
	onChange,
	categoryId = null,
	forGuest = false,
	extra,
	className,
}: {
	groups: AdminRolesDto['groups']
	value: string
	onChange: (node: string) => void
	/** Inside a category only contextual nodes apply. */
	categoryId?: string | null
	forGuest?: boolean
	/** Options after the groups. */
	extra?: ReactNode
	className?: string
}) {
	const { t, i18n } = useLingui()
	return (
		<NativeSelect
			aria-label={t`权限`}
			className={className}
			value={value}
			onChange={(event) => onChange(event.currentTarget.value)}
		>
			<option value="">{t`选择权限`}</option>
			{groups.map((group) => {
				const nodes = group.nodes.filter(
					(node) => (categoryId === null || node.contextual) && (!forGuest || node.guestAllowed),
				)
				return nodes.length === 0 ? null : (
					<optgroup key={group.id} label={permissionGroupLabel(i18n, group)}>
						{nodes.map((node) => (
							<option key={node.node} value={node.node}>
								{permissionNodeLabel(i18n, node)}
							</option>
						))}
					</optgroup>
				)
			})}
			{extra}
		</NativeSelect>
	)
}

export type GrantChoice = 'inherit' | 'allow' | 'deny'

export const choiceOf = (value: boolean | null): GrantChoice =>
	value === null ? 'inherit' : value ? 'allow' : 'deny'

export const valueOfChoice = (choice: GrantChoice): boolean | null =>
	choice === 'inherit' ? null : choice === 'allow'

/** A small row of choices with one selected; `name` groups the radios of one row. */
export function Segmented<T extends string>({
	name,
	label,
	options,
	value,
	onChange,
}: {
	name: string
	label: string
	options: ReadonlyArray<
		Readonly<{ id: T; label: string; disabled?: boolean; tone?: 'success' | 'danger' }>
	>
	value: T
	onChange: (next: T) => void
}) {
	return (
		<div
			role="radiogroup"
			aria-label={label}
			className="border-line bg-page inline-flex shrink-0 rounded-[2px] border p-0.5 text-meta"
		>
			{options.map((option) => {
				const selected = option.id === value
				const tone =
					selected && option.tone === 'success'
						? 'text-[color-mix(in_srgb,var(--c-success)_65%,var(--c-text-strong))] bg-success-soft'
						: selected && option.tone === 'danger'
							? 'text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))] bg-danger-soft'
							: selected
								? 'bg-selected text-ink-strong'
								: 'text-ink-weak hover:text-ink-strong'
				return (
					<label
						key={option.id}
						className={`rounded-[2px] px-2 py-0.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--c-accent)] ${tone} ${
							selected ? 'font-bold' : ''
						} ${option.disabled === true ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}
					>
						<input
							type="radio"
							className="sr-only"
							name={name}
							checked={selected}
							disabled={option.disabled}
							onChange={() => onChange(option.id)}
						/>
						{option.label}
					</label>
				)
			})}
		</div>
	)
}

export function Check({
	label,
	checked,
	onChange,
}: {
	label: ReactNode
	checked: boolean
	onChange: (next: boolean) => void
}) {
	return (
		<label className="text-ink flex h-control cursor-pointer items-center gap-2 text-ui select-none">
			<input
				type="checkbox"
				checked={checked}
				onChange={(event) => onChange(event.currentTarget.checked)}
				className="size-3.5 accent-[var(--c-accent)]"
			/>
			<span>{label}</span>
		</label>
	)
}

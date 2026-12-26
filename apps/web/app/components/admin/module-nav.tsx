// The modules, in the groups the admin made. Rows and group heads drag; a phone, where dragging
// does not work, arranges them with a picker on each row and arrows on each group.

import { useLingui } from '@lingui/react/macro'
import {
	ArrowDown,
	ArrowUp,
	ChevronDown,
	ChevronRight,
	FolderPlus,
	Pencil,
	Trash2,
	type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState, type DragEvent } from 'react'

import { StatusDot } from './status-dot'
import { ROW, tone } from '../stage/side-nav'
import { StageLink } from '../stage/stage'
import { ConfirmDialog } from '@pluxum/ui'
import type { ModuleHealth, ModuleProblem } from '../../lib/admin-modules'
import {
	addGroup,
	arrange,
	moveGroup,
	moveModule,
	NEW_GROUP_NAME,
	removeGroup,
	renameGroup,
	UNGROUPED_NAME,
	type ModuleLayout,
} from '../../lib/module-layout'

export type ModuleEntry = Readonly<{
	id: string
	label: string
	icon: LucideIcon
	health: ModuleHealth
	problem?: ModuleProblem
}>

type Dragged = Readonly<{ kind: 'module' | 'group'; id: string }>
/** Where a drop would land: a row or a group head, and on which side of it. */
type Over = Readonly<{ id: string; after: boolean }>

const COLLAPSED_KEY = 'pluxum.admin.collapsed-groups'
// While the sidebar is folded to its icons.
const GONE = 'side-icons:hidden'
const TOOL =
	'text-ink-weak hover:text-ink-strong hover:bg-hover grid size-6 shrink-0 cursor-pointer place-items-center rounded-[2px] disabled:cursor-default disabled:opacity-30'

export function ModuleNav({
	entries,
	layout,
	onChange,
	activeId,
	list = false,
	arranging = false,
}: {
	entries: readonly ModuleEntry[]
	layout: ModuleLayout
	onChange: (next: ModuleLayout) => void
	activeId?: string
	/** The page listing every module, rather than the sidebar. */
	list?: boolean
	/** On that page: show the controls that move things. */
	arranging?: boolean
}) {
	// The sidebar always lets groups be changed; the list only while arranging.
	const editable = !list || arranging
	const { t } = useLingui()
	const [collapsed, setCollapsed] = useState<readonly string[]>([])
	const [dragged, setDragged] = useState<Dragged | null>(null)
	const [over, setOver] = useState<Over | null>(null)
	const [naming, setNaming] = useState<string | null>(null)
	const [deleting, setDeleting] = useState<string | null>(null)

	useEffect(() => {
		try {
			const stored: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
			// oxlint-disable-next-line react/set-state-in-effect -- local storage is only there after hydration; runs once.
			if (Array.isArray(stored)) setCollapsed(stored.filter((id) => typeof id === 'string'))
		} catch {
			// Nothing remembered.
		}
	}, [])

	const toggle = (id: string) => {
		const next = collapsed.includes(id)
			? collapsed.filter((other) => other !== id)
			: [...collapsed, id]
		setCollapsed(next)
		try {
			localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next))
		} catch {
			// Folded for this visit only.
		}
	}

	const byId = new Map(entries.map((entry) => [entry.id, entry]))
	const { groups, rest } = arrange(
		layout,
		entries.map((entry) => entry.id),
	)

	const end = () => {
		setDragged(null)
		setOver(null)
	}
	const start = (next: Dragged) => (event: DragEvent) => {
		event.stopPropagation()
		event.dataTransfer.effectAllowed = 'move'
		event.dataTransfer.setData('text/plain', next.id)
		setDragged(next)
	}
	const hover = (id: string) => (event: DragEvent) => {
		if (!dragged) return
		event.preventDefault()
		const box = event.currentTarget.getBoundingClientRect()
		const after = event.clientY > box.top + box.height / 2
		if (over?.id !== id || over.after !== after) setOver({ id, after })
	}

	const dropOnRow = (row: string, group: string | null) => (event: DragEvent) => {
		event.preventDefault()
		if (dragged?.kind === 'module' && dragged.id !== row) {
			const members = group === null ? [] : (groups.find((g) => g.id === group)?.modules ?? [])
			const after = over?.after === true
			const before = after ? (members[members.indexOf(row) + 1] ?? null) : row
			onChange(moveModule(layout, dragged.id, group, before))
		}
		end()
	}

	const dropOnHead = (group: string | null) => (event: DragEvent) => {
		event.preventDefault()
		if (dragged?.kind === 'module') {
			const first = groups.find((g) => g.id === group)?.modules[0] ?? null
			onChange(moveModule(layout, dragged.id, group, first))
		} else if (dragged?.kind === 'group' && group !== null) {
			// Onto a group further down it lands below, onto one further up above.
			onChange(
				moveGroup(
					layout,
					dragged.id,
					layout.groups.findIndex((g) => g.id === group),
				),
			)
		}
		end()
	}

	const newGroup = () => {
		const id = `g-${Date.now().toString(36)}`
		onChange(addGroup(layout, id, NEW_GROUP_NAME))
		setNaming(id)
	}

	const row = (id: string, group: string | null, folded: boolean) => {
		const entry = byId.get(id)
		if (!entry) return null
		const { icon: Icon, label, health, problem } = entry
		const active = id === activeId
		const mark = over?.id === id && dragged?.kind === 'module' ? over : null
		return (
			<li
				key={id}
				data-module={id}
				draggable
				onDragStart={start({ kind: 'module', id })}
				onDragEnd={end}
				onDragOver={(event) => {
					if (dragged?.kind === 'module') hover(id)(event)
				}}
				onDrop={dropOnRow(id, group)}
				className={`flex items-center gap-2 border-y-2 border-transparent ${
					mark ? (mark.after ? 'border-b-accent' : 'border-t-accent') : ''
				} ${dragged?.id === id ? 'opacity-40' : ''} ${folded && !active ? 'hidden side-icons:flex' : ''}`}
			>
				<StageLink
					to={`/admin/plugins/${id}`}
					prefetch="intent"
					draggable={false}
					title={label}
					aria-current={active ? 'page' : undefined}
					className={`${ROW} relative min-w-0 flex-1 items-center gap-2 px-2.5 side-icons:justify-center side-icons:gap-0 ${
						list ? 'h-11' : 'h-9'
					} ${tone(active)}`}
				>
					<Icon
						aria-hidden
						size={16}
						className={`shrink-0 ${active ? 'text-accent' : 'text-ink-weak'}`}
					/>
					<span
						className={`truncate side-icons:sr-only ${health === 'off' && !active ? 'text-ink-faint' : ''}`}
					>
						{label}
					</span>
					<StatusDot
						health={health}
						problem={problem}
						className="ml-auto side-icons:absolute side-icons:top-1.5 side-icons:right-1.5 side-icons:size-1.5"
					/>
				</StageLink>
				{arranging && (
					<select
						aria-label={t`${label} 所在分组`}
						value={group ?? ''}
						onChange={(event) => {
							const to = event.target.value
							onChange(moveModule(layout, id, to === '' ? null : to))
						}}
						className="border-line-soft bg-page text-ink-weak mr-2 h-8 w-24 shrink-0 rounded-[2px] border px-1 text-meta"
					>
						<option value="">{UNGROUPED_NAME}</option>
						{groups.map((other) => (
							<option key={other.id} value={other.id}>
								{other.name}
							</option>
						))}
					</select>
				)}
			</li>
		)
	}

	const section = (
		group: Readonly<{ id: string; name: string; modules: readonly string[] }> | null,
		members: readonly string[],
		at: number,
	) => {
		const id = group?.id ?? null
		const key = id ?? 'ungrouped'
		const name = group?.name ?? UNGROUPED_NAME
		const folded = collapsed.includes(key)
		const lit = over?.id === `head:${key}`
		const Chevron = folded ? ChevronRight : ChevronDown
		return (
			<section key={key} data-group={key} aria-label={name}>
				<div
					draggable={group !== null && naming !== key}
					onDragStart={start({ kind: 'group', id: key })}
					onDragEnd={end}
					onDragOver={(event) => {
						if (dragged && !(dragged.kind === 'group' && group === null)) {
							hover(`head:${key}`)(event)
						}
					}}
					onDrop={dropOnHead(id)}
					className={`group/head flex h-7 items-center gap-0.5 rounded-[2px] pr-1 ${
						lit ? 'bg-hover ring-accent ring-1' : ''
					} ${GONE}`}
				>
					{group !== null && naming === key ? (
						<NameInput
							name={group.name}
							label={t`分组名称`}
							onDone={(next) => {
								setNaming(null)
								if (next !== null && next !== group.name) {
									onChange(renameGroup(layout, group.id, next))
								}
							}}
						/>
					) : (
						<button
							type="button"
							aria-expanded={!folded}
							onClick={() => toggle(key)}
							className="text-ink-weak hover:text-ink-strong flex min-w-0 flex-1 cursor-pointer items-center gap-1 px-2.5 text-left text-meta font-bold tracking-[0.08em]"
						>
							<span className="truncate">{name}</span>
							<Chevron aria-hidden size={12} className="shrink-0" />
						</button>
					)}
					{editable && group !== null && naming !== key && (
						<span
							className={
								list
									? 'flex'
									: 'flex opacity-0 group-hover/head:opacity-100 focus-within:opacity-100'
							}
						>
							{arranging && (
								<>
									<button
										type="button"
										className={TOOL}
										aria-label={t`上移分组 ${name}`}
										disabled={at === 0}
										onClick={() => onChange(moveGroup(layout, group.id, at - 1))}
									>
										<ArrowUp aria-hidden size={13} />
									</button>
									<button
										type="button"
										className={TOOL}
										aria-label={t`下移分组 ${name}`}
										disabled={at === groups.length - 1}
										onClick={() => onChange(moveGroup(layout, group.id, at + 1))}
									>
										<ArrowDown aria-hidden size={13} />
									</button>
								</>
							)}
							<button
								type="button"
								className={TOOL}
								aria-label={t`重命名分组 ${name}`}
								onClick={() => setNaming(key)}
							>
								<Pencil aria-hidden size={13} />
							</button>
							<button
								type="button"
								className={TOOL}
								aria-label={t`删除分组 ${name}`}
								onClick={() => {
									if (members.length > 0) setDeleting(group.id)
									else onChange(removeGroup(layout, group.id))
								}}
							>
								<Trash2 aria-hidden size={13} />
							</button>
						</span>
					)}
				</div>
				<ul>{members.map((member) => row(member, id, folded))}</ul>
			</section>
		)
	}

	const doomed = groups.find((group) => group.id === deleting)
	const doomedName = doomed?.name ?? ''

	return (
		<nav
			aria-label={t`模块`}
			className={`space-y-2 side-icons:space-y-0 ${list ? '' : 'lg:-mx-2'}`}
		>
			{groups.map((group, at) => section(group, group.modules, at))}
			{(rest.length > 0 || dragged?.kind === 'module') && section(null, rest, -1)}
			{editable && (
				<button
					type="button"
					onClick={newGroup}
					className={`${ROW} text-ink-weak hover:bg-hover hover:text-ink-strong h-8 w-full cursor-pointer items-center gap-2 px-2.5 ${GONE}`}
				>
					<FolderPlus aria-hidden size={15} />
					{t`新建分组`}
				</button>
			)}
			<ConfirmDialog
				isOpen={doomed !== undefined}
				onOpenChange={(open) => {
					if (!open) setDeleting(null)
				}}
				title={t`删除分组「${doomedName}」？`}
				body={t`里面的模块移到 Ungrouped`}
				confirmLabel={t`删除`}
				onConfirm={async () => {
					if (deleting !== null) onChange(removeGroup(layout, deleting))
					setDeleting(null)
				}}
			/>
		</nav>
	)
}

/** A group's name being typed: Enter or leaving keeps it, Escape does not. */
function NameInput({
	name,
	label,
	onDone,
}: {
	name: string
	label: string
	onDone: (next: string | null) => void
}) {
	const ref = useRef<HTMLInputElement>(null)
	const done = useRef(false)
	useEffect(() => ref.current?.select(), [])
	const finish = (keep: boolean) => {
		if (done.current) return
		done.current = true
		const value = ref.current?.value.trim() ?? ''
		onDone(keep && value !== '' ? value : null)
	}
	return (
		<input
			ref={ref}
			defaultValue={name}
			aria-label={label}
			maxLength={40}
			onBlur={() => finish(true)}
			onKeyDown={(event) => {
				// An IME's Enter picks a candidate.
				if (event.nativeEvent.isComposing) return
				if (event.key === 'Enter') finish(true)
				if (event.key === 'Escape') finish(false)
			}}
			className="border-line bg-page text-ink-strong h-6 min-w-0 flex-1 rounded-[2px] border px-2 text-meta"
		/>
	)
}

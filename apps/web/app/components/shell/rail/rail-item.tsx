import { localizedCategory, type ViewerCategoryDto } from '@pluxum/domain'
import type { AppHotkeyBinding } from '@tanstack/react-hotkeys'
import { Hash, type LucideIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { Focusable, Tooltip, TooltipTrigger } from 'react-aria-components'
import { useLingui } from '@lingui/react/macro'

import { CategoryBadgeSlots } from '../../../slots/slots'
import { StageLink } from '../../stage/stage'
import { HotkeyKeys } from '../shortcut-sheet'

/** A label of the rail: fades out while the rail shows only icons. */
export const RAIL_LABEL =
	'transition-opacity duration-300 ease-[var(--stage-ease)] rail-mini:pointer-events-none rail-mini:opacity-0'

const RAIL_ROW_BASE =
	'relative flex h-10 items-center gap-2 overflow-hidden rounded-[2px] pr-2 pl-2.5 text-ui whitespace-nowrap transition-colors'
const RAIL_ROW_ACTIVE = 'bg-selected text-ink-strong font-bold'
const RAIL_ROW_PENDING = 'bg-hover text-ink-strong'
const RAIL_ROW_IDLE = 'text-ink hover:bg-hover hover:text-ink-strong active:bg-pressed'

function railRowClass(active: boolean, pending: boolean): string {
	if (active) return `${RAIL_ROW_BASE} ${RAIL_ROW_ACTIVE}`
	if (pending) return `${RAIL_ROW_BASE} ${RAIL_ROW_PENDING}`
	return `${RAIL_ROW_BASE} ${RAIL_ROW_IDLE}`
}

/**
 * The accent bar of the rail's current destination. It carries a view-transition name, so moving
 * from one destination to another slides the bar along the rail.
 */
function RailIndicator() {
	return (
		<span
			aria-hidden
			style={{
				viewTransitionName: 'rail-indicator',
				viewTransitionClass: 'indicator',
			}}
			className="bg-accent absolute inset-y-2 left-0 w-0.5 rounded-r-[1px]"
		/>
	)
}

/** Instant side tooltip shown for rail controls and rows while the rail is folded. */
export function RailTooltip({
	label,
	enabled,
	hotkey,
	meta,
	children,
}: {
	label: string
	enabled: boolean
	hotkey?: AppHotkeyBinding
	meta?: ReactNode
	children: ComponentProps<typeof Focusable>['children']
}) {
	if (!enabled) return children
	return (
		<TooltipTrigger delay={120} closeDelay={0}>
			<Focusable>{children}</Focusable>
			<Tooltip
				placement="right"
				offset={10}
				className="rail-tooltip border-line bg-panel text-ink-strong shadow-overlay z-50 flex items-center gap-2 rounded-[2px] border px-2.5 py-1.5 text-meta"
			>
				<span className="font-bold">{label}</span>
				{meta}
				{hotkey !== undefined && hotkey !== null && <HotkeyKeys hotkey={hotkey} />}
			</Tooltip>
		</TooltipTrigger>
	)
}

/** A primary navigation destination inside the inset rail. */
export function RailNavItem({
	to,
	icon: Icon,
	label,
	active,
	pending = false,
	badge,
	badgeNoun,
	trailing,
	hotkey,
	collapsed,
	panel,
	className,
}: {
	to: string
	icon: LucideIcon
	label: string
	active: boolean
	pending?: boolean
	badge?: number
	/** What the badge counts, said by the collapsed entry's name; unread when left out. */
	badgeNoun?: string
	trailing?: ReactNode
	hotkey?: AppHotkeyBinding
	collapsed: boolean
	/** The entry opens a panel beside the page instead of leaving for one. */
	panel?: Readonly<{ open: boolean; toggle: () => void }>
	className?: string
}) {
	const { t } = useLingui()
	const ariaLabel =
		collapsed && badge !== undefined && badge > 0
			? badgeNoun === undefined
				? t`${label}（${badge} 条未读）`
				: t`${label}（${badge} 条${badgeNoun}）`
			: collapsed
				? label
				: undefined
	return (
		<li className={className}>
			<RailTooltip enabled={collapsed} label={label} hotkey={hotkey}>
				<StageLink
					to={to}
					prefetch={panel === undefined ? 'intent' : 'none'}
					aria-current={active ? 'page' : undefined}
					aria-expanded={panel?.open}
					aria-label={ariaLabel}
					onClick={(event) => {
						// A click that asks for another tab or window still gets the page.
						if (panel === undefined || event.metaKey || event.ctrlKey || event.shiftKey) return
						event.preventDefault()
						panel.toggle()
					}}
					className={railRowClass(active, pending || panel?.open === true)}
				>
					{active && <RailIndicator />}
					<span className="flex size-5 shrink-0 items-center justify-center">
						<Icon
							aria-hidden
							size={16}
							className={active || panel?.open ? 'text-accent' : 'text-ink-weak'}
						/>
					</span>
					<span
						aria-hidden={collapsed || undefined}
						className={`min-w-0 flex-1 truncate ${RAIL_LABEL}`}
					>
						{label}
					</span>
					{trailing !== undefined && (
						<span
							aria-hidden={collapsed || undefined}
							className={`ml-auto flex shrink-0 items-center gap-1.5 empty:hidden ${RAIL_LABEL}`}
						>
							{trailing}
						</span>
					)}
					{badge !== undefined && badge > 0 && (
						<>
							<span
								className={`bg-accent text-page animate-pop-in min-w-5 shrink-0 rounded-[2px] px-1 text-center text-micro leading-5 font-bold tabular-nums ${RAIL_LABEL}`}
							>
								{badge > 99 ? '99+' : badge}
							</span>
							<span
								aria-hidden
								className="bg-accent text-page pointer-events-none absolute top-0.5 right-0.5 min-w-4 rounded-[2px] px-0.5 text-center text-micro leading-4 font-bold tabular-nums opacity-0 transition-opacity duration-300 ease-[var(--stage-ease)] rail-mini:opacity-100"
							>
								{badge > 99 ? '99+' : badge}
							</span>
						</>
					)}
				</StageLink>
			</RailTooltip>
		</li>
	)
}

/**
 * A category row inside the inset rail, with thread count and a right-aligned weather badge.
 * When `rich` is true and the category has a description, renders a two-line card that collapses
 * smoothly to a single icon slot when folded.
 */
export function RailCategoryItem({
	category: stored,
	active,
	pending = false,
	collapsed,
	rich = false,
}: {
	category: ViewerCategoryDto
	active: boolean
	pending?: boolean
	collapsed: boolean
	rich?: boolean
}) {
	const { i18n } = useLingui()
	const category = localizedCategory(stored, i18n.locale)
	const showDescription = rich && category.description.trim() !== ''
	return (
		<li>
			<RailTooltip
				enabled={collapsed}
				label={category.name}
				meta={
					<span className="flex items-center gap-1.5">
						<span className="text-ink-weak tabular-nums">{category.threadCount}</span>
						<CategoryBadgeSlots categoryId={category.id} />
					</span>
				}
			>
				<StageLink
					to={`/c/${category.slug}`}
					prefetch="intent"
					aria-current={active ? 'page' : undefined}
					aria-label={collapsed ? category.name : undefined}
					className={`${railRowClass(active, pending)} ${showDescription ? 'h-auto py-2.5' : ''}`}
				>
					{active && <RailIndicator />}
					<div className="flex min-w-0 flex-1 flex-col justify-center">
						<div className="flex min-w-0 items-center gap-2">
							{/* Icons only: every category would be the same 「#」, so the slot cross-fades to the
							    category's first character. */}
							<span className="relative flex size-5 shrink-0 items-center justify-center">
								<Hash
									aria-hidden
									size={15}
									className={`transition-opacity duration-300 ease-[var(--stage-ease)] rail-mini:opacity-0 ${active ? 'text-accent' : 'text-ink-weak'}`}
								/>
								<span
									aria-hidden
									className={`absolute inset-0 flex items-center justify-center rounded-[2px] text-meta font-bold opacity-0 transition-opacity duration-300 ease-[var(--stage-ease)] rail-mini:opacity-100 ${
										active ? 'text-accent' : 'bg-control text-ink-strong'
									}`}
								>
									{Array.from(category.name)[0] ?? '#'}
								</span>
							</span>
							<span
								aria-hidden={collapsed || undefined}
								className={`min-w-0 flex-1 truncate ${RAIL_LABEL}`}
							>
								{category.name}
							</span>
							<span
								aria-hidden={collapsed || undefined}
								className={`ml-auto flex shrink-0 items-center gap-1.5 ${RAIL_LABEL}`}
							>
								<span
									className={`text-right text-meta tabular-nums ${
										active ? 'text-ink' : 'text-ink-weak/80'
									}`}
								>
									{category.threadCount}
								</span>
								{/* Collapse when empty (weather disabled or all quiet) so counts align flush right. */}
								<span className="flex min-w-5 justify-end empty:hidden">
									<CategoryBadgeSlots categoryId={category.id} />
								</span>
							</span>
						</div>
						{showDescription && (
							<div className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-300 ease-[var(--stage-ease)] rail-mini:grid-rows-[0fr] rail-mini:opacity-0">
								<p className="text-ink-weak/70 min-h-0 truncate overflow-hidden pt-0.5 pl-7 text-micro leading-snug">
									{category.description}
								</p>
							</div>
						)}
					</div>
				</StageLink>
			</RailTooltip>
		</li>
	)
}

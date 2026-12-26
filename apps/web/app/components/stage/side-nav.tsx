import type { LucideIcon } from 'lucide-react'

import { StageLink } from './stage'

export type SideNavItem = Readonly<{
	to: string
	label: string
	icon: LucideIcon
	active: boolean
	/** Shown beside the list without having been picked: marked on wide screens only. */
	standIn?: boolean
	/** Pages of this section, listed under it. */
	pages?: readonly Readonly<{ to: string; label: string; active: boolean }>[]
}>

export type SideNavGroup = Readonly<{ label?: string; items: readonly SideNavItem[] }>

export const ROW = 'flex rounded-[2px] text-ui transition-colors'
const IDLE = 'text-ink hover:bg-hover hover:text-ink-strong active:bg-pressed'
export const tone = (active: boolean) => (active ? 'bg-selected text-ink-strong font-bold' : IDLE)
const STAND_IN = `${IDLE} lg:bg-selected lg:text-ink-strong lg:font-bold`
// While the column is folded to its icons.
const GONE = 'side-icons:hidden'

/** The sections of a page, as its second column. */
export function SideNav({ label, groups }: { label: string; groups: readonly SideNavGroup[] }) {
	return (
		<nav aria-label={label} className="space-y-4 lg:-mx-2 side-icons:space-y-0.5">
			{groups.map((group) => (
				<section key={group.items[0]?.to} aria-label={group.label}>
					{group.label !== undefined && (
						<p
							aria-hidden
							className={`text-ink-weak mb-1 px-2.5 text-meta font-bold tracking-[0.08em] ${GONE}`}
						>
							{group.label}
						</p>
					)}
					<ul className="space-y-0.5">
						{group.items.map((item) => (
							<SideNavRow key={item.to} item={item} />
						))}
					</ul>
				</section>
			))}
		</nav>
	)
}

function SideNavRow({ item }: { item: SideNavItem }) {
	const { to, label, icon: Icon, active, standIn = false, pages = [] } = item
	// When one of its pages is the open one, that page carries the mark.
	const marked = active && !pages.some((page) => page.active)
	const iconTone = active
		? 'text-accent'
		: standIn
			? 'text-ink-weak lg:text-accent'
			: 'text-ink-weak'
	return (
		<li>
			<StageLink
				to={to}
				prefetch="intent"
				title={label}
				aria-current={marked ? 'page' : undefined}
				className={`${ROW} h-10 items-center gap-2 px-2.5 lg:h-9 side-icons:justify-center side-icons:gap-0 ${standIn ? STAND_IN : tone(marked)}`}
			>
				<Icon aria-hidden size={16} className={`shrink-0 ${iconTone}`} />
				<span
					className={`truncate side-icons:sr-only ${active ? 'text-ink-strong font-bold' : ''}`}
				>
					{label}
				</span>
			</StageLink>
			{pages.length > 0 && (
				<ul className={`mt-0.5 space-y-0.5 ${GONE}`}>
					{pages.map((page) => (
						<li key={page.to}>
							<StageLink
								to={page.to}
								prefetch="intent"
								aria-current={page.active ? 'page' : undefined}
								className={`${ROW} h-9 items-center pr-2.5 pl-[34px] lg:h-8 ${tone(page.active)}`}
							>
								<span className="truncate">{page.label}</span>
							</StageLink>
						</li>
					))}
				</ul>
			)}
		</li>
	)
}

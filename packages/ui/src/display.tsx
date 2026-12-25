import { ChevronRight, CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { createContext, useContext, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'

import { formatDateTime, formatHumanTime } from './format.ts'
import { useUiTimeZone } from './context.ts'
import { StageLink } from './stage-link.tsx'

/** Small inline label. `accent` marks the one thing worth noticing (pinned, own role). */
export type TagTone = 'neutral' | 'accent' | 'warning' | 'danger' | 'success'

// A tone's text sits on a tint of the same tone, which costs contrast (Nord's accent on its own
// tint is under 4:1); blending the text toward the strong ink keeps the hue and reads at 4.5:1.
const TAG_TONES: Record<TagTone, string> = {
	neutral: 'bg-control text-ink-weak',
	accent: 'bg-accent-soft text-[color-mix(in_srgb,var(--c-accent)_65%,var(--c-text-strong))]',
	warning: 'bg-warning-soft text-[color-mix(in_srgb,var(--c-warning)_65%,var(--c-text-strong))]',
	danger: 'bg-danger-soft text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]',
	success: 'bg-success-soft text-[color-mix(in_srgb,var(--c-success)_65%,var(--c-text-strong))]',
}

export function Tag({
	tone = 'neutral',
	icon: Icon,
	className,
	children,
}: {
	tone?: TagTone
	icon?: LucideIcon
	className?: string
	children: React.ReactNode
}) {
	return (
		<span
			className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-[2px] px-1.5 text-meta leading-none whitespace-nowrap ${TAG_TONES[tone]} ${className ?? ''}`}
		>
			{Icon !== undefined && <Icon aria-hidden size={12} strokeWidth={2} />}
			{children}
		</span>
	)
}

// Single-stroke characters read as punctuation on their own (「一」 looks like a minus sign), so a
// name that starts with one shows its next character instead.
const STROKE_CHARACTERS = new Set(['一', '丨', '丶', '丿', '乙', '亅', '乚', '乛'])

function monogramOf(name: string): string {
	const characters = Array.from(name.trim())
	const first = characters[0]
	if (first === undefined) return '?'
	const next = characters[1]
	if (STROKE_CHARACTERS.has(first) && next !== undefined && next.trim() !== '')
		return next.toUpperCase()
	return first.toUpperCase()
}

const AVATAR_SIZES = {
	sm: 'size-5 text-micro',
	md: 'size-7 text-ui',
	lg: 'size-9 text-heading',
	xl: 'size-16 text-[26px]',
}

/**
 * A user's picture when there is one (`src`), otherwise `art`, otherwise a monogram: the first
 * character of the name on the control colour. A picture that fails to load falls back the same way.
 */
export function Avatar({
	name,
	src,
	art,
	size = 'md',
}: {
	name: string
	src?: string
	/** A drawing in place of the monogram, filling the box. */
	art?: React.ReactNode
	size?: keyof typeof AVATAR_SIZES
}) {
	const [failed, setFailed] = useState<string | null>(null)
	const box = `border-line inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[2px] border select-none ${AVATAR_SIZES[size]}`
	if (src === undefined || failed === src) {
		if (art === undefined) {
			return (
				<span aria-hidden className={`bg-control text-ink-strong font-bold ${box}`}>
					{monogramOf(name)}
				</span>
			)
		}
		return (
			<span aria-hidden className={`bg-control ${box}`}>
				{art}
			</span>
		)
	}
	return (
		<span aria-hidden className={`bg-control ${box}`}>
			<img
				src={src}
				alt=""
				loading="lazy"
				decoding="async"
				className="size-full object-cover"
				// An error before hydration is missed by onError; check once mounted.
				ref={(image) => {
					if (image?.complete === true && image.naturalWidth === 0) setFailed(src)
				}}
				onError={() => setFailed(src)}
			/>
		</span>
	)
}

// One clock for every timestamp on the page: a single interval re-renders them together, and only
// while some timestamp is mounted.
const CLOCK_STEP = 10_000
let clock = Date.now()
const clockListeners = new Set<() => void>()
let clockTimer: ReturnType<typeof setInterval> | undefined

function subscribeToClock(listener: () => void) {
	if (clockListeners.size === 0) {
		clock = Date.now()
		clockTimer = setInterval(() => {
			clock = Date.now()
			for (const notify of clockListeners) notify()
		}, CLOCK_STEP)
	}
	clockListeners.add(listener)
	// The first listener of a page was rendered from the server's clock: catch up at once.
	listener()
	return () => {
		clockListeners.delete(listener)
		if (clockListeners.size === 0) clearInterval(clockTimer)
	}
}

/** A moment as people say it (`3分钟前`, `3月2日`); hover for the exact minute. */
export function Timestamp({ iso, className }: { iso: string; className?: string }) {
	const { i18n } = useLingui()
	const timeZone = useUiTimeZone()
	const ticked = useSyncExternalStore(subscribeToClock, () => clock, Date.now)
	// Something made since the last tick is new, not a few seconds in the future.
	const ahead = new Date(iso).getTime() - ticked
	const now = ahead > 0 && ahead <= CLOCK_STEP ? ticked + ahead : ticked
	return (
		// The server and the browser read the clock at different moments, so their words may differ.
		<time
			dateTime={iso}
			title={formatDateTime(iso, i18n.locale, timeZone)}
			suppressHydrationWarning
			className={`tabular-nums ${className ?? ''}`}
		>
			{formatHumanTime(iso, now, i18n, timeZone)}
		</time>
	)
}

/**
 * The three tiers of a meta row. With no separators, they are what tells the items apart:
 * - `primary`: who or what the row is about (an author, a label); strong and bold.
 * - `secondary`: where it belongs (a category, a scope); body text.
 * - `tertiary`: when and how much (a time, a count, a floor); faint, one size down.
 */
export type MetaTone = 'primary' | 'secondary' | 'tertiary'

const META_TONES: Record<MetaTone, string> = {
	primary: 'text-ink-strong font-bold',
	secondary: 'text-ink',
	tertiary: 'text-ink-faint text-micro tabular-nums',
}

const MetaItemElement = createContext<'li' | 'span'>('li')

/**
 * A row of facts about one thing (author, category, time), one `MetaItem` each. Items are told
 * apart by spacing and by their tone, never by separator glyphs. Inside phrasing content (a
 * button, a heading, a badge) pass `as="span"`; the items follow.
 */
export function MetaList({
	as: Element = 'ul',
	className,
	children,
}: {
	as?: 'ul' | 'span'
	className?: string
	children: ReactNode
}) {
	return (
		<MetaItemElement.Provider value={Element === 'ul' ? 'li' : 'span'}>
			<Element className={`flex min-w-0 items-center gap-x-3 ${className ?? ''}`}>
				{children}
			</Element>
		</MetaItemElement.Provider>
	)
}

export function MetaItem({
	tone = 'secondary',
	className,
	children,
}: {
	tone?: MetaTone
	className?: string
	children: ReactNode
}) {
	const classes = `${META_TONES[tone]} ${className ?? ''}`
	return useContext(MetaItemElement) === 'li' ? (
		<li className={classes}>{children}</li>
	) : (
		<span className={classes}>{children}</span>
	)
}

/** A heading's count (`版块 12`): set off from the bold label by weight, size and tone. */
export function HeadingCount({ value }: { value: number }) {
	return (
		<span className="text-ink-faint ml-2 text-micro font-normal tracking-normal tabular-nums">
			{value}
		</span>
	)
}

export function Crumbs({
	items,
	className = 'mb-4',
}: {
	items: ReadonlyArray<{ label: string; to?: string }>
	/** Placement; the default leaves room under a breadcrumb that opens a page. */
	className?: string
}) {
	const { t } = useLingui()
	return (
		<nav
			aria-label={t`位置`}
			className={`text-ink-weak flex min-w-0 items-center gap-1.5 text-meta ${className}`}
		>
			{items.map((item, index) => (
				<span key={item.to ?? item.label} className="flex min-w-0 items-center gap-1">
					{index > 0 && <ChevronRight aria-hidden size={12} className="shrink-0" />}
					{item.to === undefined ? (
						<span className="text-ink truncate" aria-current="page">
							{item.label}
						</span>
					) : (
						<StageLink to={item.to} className="hover:text-ink-strong shrink-0">
							{item.label}
						</StageLink>
					)}
				</span>
			))}
		</nav>
	)
}

/**
 * What the frame adds to the end of a pane's head on wide screens: the button that folds a side
 * column, in whichever head the column opens with.
 */
export const PaneHeadTools: React.Context<ReactNode> = createContext<ReactNode>(null)

function HeadTools() {
	const tools = useContext(PaneHeadTools)
	return tools === null ? null : (
		<div className="ml-auto flex shrink-0 items-center max-lg:hidden">{tools}</div>
	)
}

/**
 * Title row of a page: heading, optional description and meta, actions on the right.
 *
 * On wide screens it is the pane's head (`pane-bar`): the title at heading size with the actions
 * beside it, sticky at the top of the pane, and the description moves just under it. Phones lay
 * it out as a page title under the top bar. `bar={false}` keeps the page-title layout at every
 * width, for a page whose pane head holds something else (a thread: breadcrumb and actions).
 */
export function PageHeader({
	title,
	description,
	meta,
	actions,
	bar = true,
}: {
	title: React.ReactNode
	description?: string
	meta?: React.ReactNode
	actions?: React.ReactNode
	bar?: boolean
}) {
	const hasDescription = description !== undefined && description !== ''
	return (
		<>
			<header
				className={`mb-6 flex flex-wrap items-start justify-between gap-4 ${
					bar ? 'lg:pane-bar lg:flex-nowrap lg:items-center lg:justify-start' : ''
				}`}
			>
				<div className={`min-w-0 flex-1 basis-64 ${bar ? 'lg:basis-auto' : ''}`}>
					<h1
						className={`text-ink-strong text-[20px] leading-snug font-bold break-words ${
							bar ? 'lg:truncate lg:text-heading' : ''
						}`}
					>
						{title}
					</h1>
					{hasDescription && (
						<p className={`text-ink-weak mt-1 break-words ${bar ? 'lg:hidden' : ''}`}>
							{description}
						</p>
					)}
					{meta !== undefined && (
						<div className="text-ink-weak mt-2.5 flex flex-wrap items-center gap-2.5 text-meta">
							{meta}
						</div>
					)}
				</div>
				{actions !== undefined && (
					// Never wider than the page: a long row of tabs scrolls inside its own box.
					<div className="flex max-w-full shrink-0 items-center gap-2">{actions}</div>
				)}
				{bar && <HeadTools />}
			</header>
			{bar && hasDescription && (
				<p className="text-ink-weak -mt-1 mb-5 break-words max-lg:hidden">{description}</p>
			)}
		</>
	)
}

/** A pane head on wide screens only (see `PageHeader`): for panes whose head is not a page title. */
export function PaneBar({
	className,
	children,
}: {
	className?: string
	children: React.ReactNode
}) {
	return (
		<div className={`lg:pane-bar max-lg:hidden ${className ?? ''}`}>
			{children}
			<HeadTools />
		</div>
	)
}

/** A raised panel; lists inside get dividers from `divide-line`. */
export function Panel({
	as: Element = 'div',
	className,
	children,
}: {
	as?: 'div' | 'ul' | 'ol' | 'section' | 'article'
	className?: string
	children: React.ReactNode
}) {
	return <Element className={`bg-panel rounded-[2px] ${className ?? ''}`}>{children}</Element>
}

export function SectionLabel({
	children,
	actions,
}: {
	children: React.ReactNode
	actions?: React.ReactNode
}) {
	return (
		<div className="mb-3 flex min-h-7 items-center justify-between gap-3">
			<h2 className="section-label">{children}</h2>
			{actions}
		</div>
	)
}

export function EmptyState({
	icon: Icon,
	title,
	hint,
	action,
}: {
	icon: LucideIcon
	title: string
	hint?: string
	action?: React.ReactNode
}) {
	return (
		<div className="border-line flex flex-col items-center gap-2 rounded-[2px] border border-dashed px-6 py-14 text-center">
			<Icon aria-hidden size={20} className="text-ink-weak" strokeWidth={1.75} />
			<p className="text-ink-strong font-bold">{title}</p>
			{hint !== undefined && <p className="text-ink-weak max-w-sm">{hint}</p>}
			{action !== undefined && <div className="mt-2">{action}</div>}
		</div>
	)
}

export type NoticeTone = 'info' | 'success' | 'warning' | 'danger'

const NOTICE: Record<NoticeTone, { icon: LucideIcon; className: string }> = {
	info: { icon: Info, className: 'border-line bg-panel text-ink' },
	success: {
		icon: CircleCheck,
		className:
			'border-success/40 bg-success-soft text-[color-mix(in_srgb,var(--c-success)_65%,var(--c-text-strong))]',
	},
	warning: {
		icon: TriangleAlert,
		className:
			'border-warning/40 bg-warning-soft text-[color-mix(in_srgb,var(--c-warning)_65%,var(--c-text-strong))]',
	},
	danger: {
		icon: CircleAlert,
		className:
			'border-danger/40 bg-danger-soft text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]',
	},
}

/** An inline message. Danger and warning notices are announced to assistive technology. */
export function Notice({
	tone = 'info',
	icon,
	animate = false,
	children,
	className,
}: {
	tone?: NoticeTone
	/** Replaces the tone's default icon. */
	icon?: LucideIcon
	/** Play a short entrance animation for dynamically appearing alerts. */
	animate?: boolean
	children: React.ReactNode
	className?: string
}) {
	const { icon: toneIcon, className: toneClass } = NOTICE[tone]
	const Icon = icon ?? toneIcon
	return (
		<div
			role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'}
			className={`${animate ? 'animate-notice-in ' : ''}flex items-start gap-2.5 rounded-[2px] border px-4 py-3 ${toneClass} ${className ?? ''}`}
		>
			<Icon aria-hidden size={16} className="mt-px shrink-0" />
			<div className="min-w-0 flex-1">{children}</div>
		</div>
	)
}

/** The API's message for a failed form submission, if there is one. */
export function FormError({ message }: { message: string | undefined }) {
	if (message === undefined) return null
	return (
		<Notice tone="danger" animate>
			{message}
		</Notice>
	)
}

/** One choice of a `SegmentNav`: a link, or a button where the choice is not in the URL. */
export type SegmentNavItem = Readonly<{ active: boolean; content: React.ReactNode }> &
	(Readonly<{ to: string }> | Readonly<{ id: string; onSelect: () => void }>)

/**
 * Switches between the few views of a page or a column: plain words, the current one underlined.
 * With `column` it is the row under a side column's head, its line reaching the column's edges.
 * `name` is unique on the page: the underline slides under it.
 */
export function SegmentNav({
	label,
	name,
	items,
	tabs = false,
	column = false,
}: {
	label: string
	name: string
	items: readonly SegmentNavItem[]
	tabs?: boolean
	column?: boolean
}) {
	const Row = tabs ? 'div' : 'nav'
	return (
		<Row
			role={tabs ? 'tablist' : undefined}
			aria-label={label}
			className={`flex h-10 gap-5 ${
				column ? 'border-line-soft -mx-4 -mt-3 mb-2 border-b px-4 lg:-mt-5' : ''
			}`}
		>
			{items.map((item) => {
				const { active, content } = item
				const shared = {
					role: tabs ? 'tab' : undefined,
					'aria-selected': tabs ? active : undefined,
					'aria-current': !tabs && active ? ('true' as const) : undefined,
					className: `relative flex cursor-pointer items-center gap-1.5 text-ui whitespace-nowrap transition-colors ${
						active ? 'text-ink-strong font-bold' : 'text-ink-weak hover:text-ink-strong'
					}`,
				}
				const isLink = 'to' in item
				const inside = (
					<>
						{content}
						{active && (
							<TabIndicator
								name={name}
								transition={isLink}
								className={column ? '-bottom-px' : ''}
							/>
						)}
					</>
				)
				return isLink ? (
					<StageLink key={item.to} to={item.to} {...shared}>
						{inside}
					</StageLink>
				) : (
					<button key={item.id} type="button" onClick={item.onSelect} {...shared}>
						{inside}
					</button>
				)
			})}
		</Row>
	)
}

/** How many a `SegmentNav` choice holds, beside its name; nothing for none. */
export function SegmentCount({ count }: { count: number }): React.ReactNode {
	if (count <= 0) return null
	return <span className="text-ink-faint text-meta font-normal tabular-nums">{count}</span>
}

/** Sliding fill for a relative segment inside an isolated row. Use a unique name per row. */
export function SegmentIndicator({ name }: { name: string }) {
	return (
		<span
			aria-hidden
			style={{ viewTransitionName: name, viewTransitionClass: 'indicator' }}
			className="bg-selected absolute inset-0 -z-10 rounded-[2px]"
		/>
	)
}

/**
 * The underline of the selected tab. Its view-transition name (unique per tab row) makes a switch
 * slide it from the old tab to the new one; every indicator shares the `indicator` class, which
 * app.css animates. The parent needs `relative`.
 */
export function TabIndicator({
	name,
	className,
	transition = true,
}: {
	name: string
	className?: string
	transition?: boolean
}) {
	return (
		<span
			aria-hidden
			style={
				transition ? { viewTransitionName: name, viewTransitionClass: 'indicator' } : undefined
			}
			className={`bg-accent absolute inset-x-0 bottom-0 h-0.5 ${className ?? ''}`}
		/>
	)
}

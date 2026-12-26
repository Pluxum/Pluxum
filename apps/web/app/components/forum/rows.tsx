import { isUnread, localizedCategory, type CategoryDto, type ThreadDto } from '@pluxum/domain'
import type { ReplaceableComponentProps } from '@pluxum/sdk/web'
import { Lock, MessageSquare, Pin } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { StageLink } from '../stage/stage'
import { isAnonymousUser } from '../../lib/anonymous'
import { MetaItem, MetaList, Panel, Tag, Timestamp } from '@pluxum/ui'
import { NoteCard } from './note-card'
import { UserAvatar } from './user-avatar'
import { Replaceable } from '../../lib/replaceable'
import { ThreadBadgeSlots } from '../../slots/slots'

/** A dot before the title of a thread with activity the viewer has not read. */
export function UnreadDot({
	thread,
	hidden = false,
	className = 'mr-2',
}: {
	thread: Pick<ThreadDto, 'ext' | 'lastPostAt'>
	hidden?: boolean
	/** Where it sits: by default inline before a title. */
	className?: string
}) {
	const { t } = useLingui()
	if (hidden || !isUnread(thread)) return null
	return (
		// Inline in the title's text, so it stays on the title's first line however long the title.
		<span
			role="img"
			aria-label={t`有未读内容`}
			title={t`有未读内容`}
			className={`bg-accent mb-px inline-block size-2 shrink-0 rounded-full align-middle ${className}`}
		/>
	)
}

/**
 * Pinned / locked markers of a thread, then the tags of running extensions (「已解决」).
 * `tagClassName` places the own ones, e.g. inline before a title.
 */
export function ThreadFlags({
	thread,
	tagClassName,
}: {
	thread: ThreadDto
	tagClassName?: string
}) {
	return (
		<>
			{thread.pinned && (
				<Tag tone="accent" icon={Pin} className={tagClassName}>
					<Trans>置顶</Trans>
				</Tag>
			)}
			{thread.locked && (
				<Tag icon={Lock} className={tagClassName}>
					<Trans>已锁定</Trans>
				</Tag>
			)}
			<ThreadBadgeSlots thread={thread} tagClassName={tagClassName} />
		</>
	)
}

/**
 * One thread in a list; adapts via `@container/threads` between wide and split-pane widths.
 * `href` comes from the list's stage (`useStageLinks().detail`), so the thread opens beside it.
 * Lists that mix categories (the overview, a profile) pass `category`, shown as a link in the meta
 * line; a profile's list hides the author it is all by. `time` is the one moment the row shows: the
 * latest activity unless the list is ordered by when threads started.
 */
export function ThreadRow({
	isActive = false,
	showAuthor = true,
	time = 'last',
	...rest
}: Omit<ReplaceableComponentProps['ThreadListItem'], 'isActive' | 'showAuthor' | 'time'> &
	Partial<Pick<ReplaceableComponentProps['ThreadListItem'], 'isActive' | 'showAuthor' | 'time'>>) {
	return <ReplaceableThreadRow {...rest} isActive={isActive} showAuthor={showAuthor} time={time} />
}

function BuiltInThreadRow({
	thread,
	href,
	isActive,
	category,
	showAuthor,
	time,
	trailingAction,
}: ReplaceableComponentProps['ThreadListItem']) {
	const { t, i18n } = useLingui()
	const shownTime = time === 'created' ? thread.createdAt : thread.lastPostAt
	const noteAuthor = thread.author.displayName
	const meta = [
		showAuthor && (
			<MetaItem key="author" tone="primary" className="min-w-0 truncate">
				{isAnonymousUser(thread.author) ? (
					thread.author.displayName
				) : (
					// Above the row link's box, so the name opens the profile instead.
					<StageLink to={`/u/${thread.author.handle}`} className="relative z-10 hover:underline">
						{thread.author.displayName}
					</StageLink>
				)}
			</MetaItem>
		),
		category !== undefined && (
			<MetaItem key="category" className="max-w-48 shrink-0 truncate">
				<StageLink
					to={`/c/${category.slug}`}
					prefetch="intent"
					className="hover:text-ink-strong relative z-10 hover:underline"
				>
					{localizedCategory(category, i18n.locale).name}
				</StageLink>
			</MetaItem>
		),
	].filter((item) => item !== false)
	return (
		<li
			className={`hover:bg-hover active:bg-pressed relative flex items-start gap-4 border-l-2 px-5 py-4 transition-colors ${
				isActive ? 'border-l-accent bg-selected' : 'border-l-transparent'
			}`}
		>
			{showAuthor && (
				<div className="hidden shrink-0 @lg/threads:block">
					<UserAvatar user={thread.author} />
				</div>
			)}
			<div className="min-w-0 flex-1">
				{/* Dot, flags and title share one line of text, so markers never sit on a line of their own.
				    Two lines at most at every width: a title without spaces would otherwise fill the row. */}
				<p className="line-clamp-2 [overflow-wrap:anywhere]">
					<UnreadDot thread={thread} hidden={isActive} />
					<span className="inline-flex max-w-full flex-wrap items-center gap-1 align-middle not-empty:mr-1.5 *:mr-0 [&>*:nth-child(n+4)]:hidden @lg/threads:[&>*:nth-child(n+4)]:inline-flex">
						<ThreadFlags thread={thread} tagClassName="mr-1.5 align-[1px]" />
					</span>
					{/* The link's box covers the row, so the whole row is clickable. */}
					<StageLink
						to={href}
						prefetch="intent"
						data-thread-link
						aria-current={isActive ? 'page' : undefined}
						title={thread.kind === 'note' ? undefined : thread.title}
						className="text-ink-strong text-ui font-bold after:absolute after:inset-0 @lg/threads:text-title"
					>
						{thread.kind === 'note' ? t`${noteAuthor} 的动态` : thread.title}
					</StageLink>
				</p>
				<div className="text-ink-weak mt-1.5 flex items-center justify-between gap-3 text-meta">
					<MetaList>
						{meta}
						{/* Wide rows show the moment in the right column instead. */}
						<MetaItem tone="tertiary" className="shrink-0 whitespace-nowrap @lg/threads:hidden">
							<Timestamp iso={shownTime} />
						</MetaItem>
					</MetaList>
					<span className="flex shrink-0 items-center gap-1 tabular-nums @lg/threads:hidden">
						<MessageSquare aria-hidden size={12} />
						{thread.replyCount}
						<span className="sr-only">
							<Trans context="noun">回复</Trans>
						</span>
					</span>
				</div>
			</div>
			<div className="hidden shrink-0 flex-col items-end gap-1 text-meta @lg/threads:flex">
				<span className="text-ink-strong flex items-center gap-1 tabular-nums">
					<MessageSquare aria-hidden size={13} className="text-ink-weak" />
					{thread.replyCount}
					<span className="sr-only">
						<Trans context="noun">回复</Trans>
					</span>
				</span>
				<span className="text-ink-faint text-micro whitespace-nowrap">
					{time === 'last' && (
						<span className="sr-only">
							<Trans>最后回复</Trans>{' '}
						</span>
					)}
					<Timestamp iso={shownTime} />
				</span>
			</div>
			{trailingAction !== undefined && (
				<div className="relative z-10 shrink-0 self-start">{trailingAction}</div>
			)}
		</li>
	)
}

/** What an extension may replace (`ThreadListItem`); `ThreadRow` fills in the defaults. */
const ReplaceableThreadRow = Replaceable('ThreadListItem', BuiltInThreadRow)

/**
 * Renders a list of topics (`ThreadRow`) and notes (`NoteCard`) inside a `Panel` list.
 * Callers customize container bleed classes, active-item matching, category display, and actions.
 */
export function ThreadList<T extends ThreadDto>({
	items,
	hrefOf,
	activeRef,
	categoryOf,
	showNoteCategory = false,
	showAuthor = true,
	time = 'last',
	freshId,
	trailingActionOf,
	className = 'divide-line divide-y',
}: {
	items: readonly T[]
	hrefOf: (thread: T) => string
	activeRef?: string
	categoryOf?: (thread: T) => Pick<CategoryDto, 'slug' | 'name' | 'i18n'> | undefined
	showNoteCategory?: boolean
	showAuthor?: boolean
	time?: 'last' | 'created'
	freshId?: string | null
	trailingActionOf?: (thread: T) => React.ReactNode
	className?: string
}) {
	return (
		<Panel as="ul" className={className}>
			{items.map((thread) => {
				const href = hrefOf(thread)
				const isActive =
					activeRef !== undefined && (thread.ref === activeRef || thread.id === activeRef)
				const category = categoryOf?.(thread)
				const trailingAction = trailingActionOf?.(thread)
				return thread.kind === 'note' ? (
					<NoteCard
						key={thread.id}
						thread={thread}
						href={href}
						isActive={isActive}
						category={showNoteCategory ? category : undefined}
						showAuthor={showAuthor}
						fresh={freshId != null && thread.id === freshId}
						trailingAction={trailingAction}
					/>
				) : (
					<ThreadRow
						key={thread.id}
						thread={thread}
						href={href}
						isActive={isActive}
						category={category}
						showAuthor={showAuthor}
						time={time}
						trailingAction={trailingAction}
					/>
				)
			})}
		</Panel>
	)
}

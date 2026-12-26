import { localizedCategory, type CategoryDto, type PostDto, type ThreadDto } from '@pluxum/domain'
import type { ReplaceableComponentProps } from '@pluxum/sdk/web'
import { MessageSquare, Send } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useFetcher } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { isAnonymousUser } from '../../lib/anonymous'
import { Replaceable } from '../../lib/replaceable'
import { PostFooterSlots, PostReactionSlots } from '../../slots/slots'
import { Composer } from '../composer/composer'
import { StageLink, useStageNavigate } from '../stage/stage'
import {
	Button,
	FormError,
	MetaItem,
	MetaList,
	Notice,
	Panel,
	Timestamp,
	imagesForClick,
	useLightbox,
} from '@pluxum/ui'
import { UnreadDot } from './rows'
import { UserAvatar } from './user-avatar'

const POST_BODY_SPACING = { floor: ' pt-1', continued: '', reply: ' mt-0.5' } as const

/** A post's text, from the HTML the forum core has already filtered against its allowlist. */
function BuiltInPostBody({ post, html, variant }: ReplaceableComponentProps['PostBody']) {
	return (
		<div
			data-post-id={post.id}
			className={`post-body${POST_BODY_SPACING[variant]}${post.bodyFormat === 'plain' ? ' post-body--plain' : ''}`}
			dangerouslySetInnerHTML={{ __html: html }}
		/>
	)
}

/** An extension may replace it (`PostBody`). */
const PostBody = Replaceable('PostBody', BuiltInPostBody)

/** Whether a click landed on something of its own (a link, a button, a field) inside the card. */
function onOwnControl(target: EventTarget | null, card: HTMLElement): boolean {
	const element = target instanceof Element ? target : null
	const control = element?.closest(
		'a, button, input, textarea, select, [role="button"], label, summary, details, span.spoiler',
	)
	return control !== null && control !== undefined && card.contains(control)
}

/**
 * A note in a list, as a card: who wrote it and when, what it says (long ones fold), what
 * extensions put under it (likes, images), how many replies it has and, in the overview feed, the
 * newest of them. Clicking the card away from its own links opens the note beside the list, like a
 * row's title does; clicking the newest reply opens the note at that reply.
 */
export function NoteCard({
	thread,
	href,
	isActive = false,
	category,
	showAuthor = true,
	fresh = false,
	trailingAction,
}: {
	thread: ThreadDto
	href: string
	isActive?: boolean
	/** Just posted from the box on this page: lit up for a moment where it landed. */
	fresh?: boolean
	/** Lists that mix categories name the stream, like a row names its category. */
	category?: Pick<CategoryDto, 'slug' | 'name' | 'i18n'>
	showAuthor?: boolean
	trailingAction?: React.ReactNode
}) {
	const { t, i18n } = useLingui()
	const navigate = useStageNavigate()
	const lightbox = useLightbox()
	const opening = thread.opening
	const body = useRef<HTMLDivElement>(null)
	// Long notes fold to a few lines; the fold only shows once the body is known to overflow.
	const [overflows, setOverflows] = useState(false)
	const [unfolded, setUnfolded] = useState(false)
	useEffect(() => {
		const element = body.current
		if (element === null) return undefined
		const check = () => setOverflows(element.scrollHeight > element.clientHeight + 1)
		check()
		const observer = new ResizeObserver(check)
		observer.observe(element)
		return () => observer.disconnect()
	}, [])

	return (
		<li
			className={`hover:bg-hover relative cursor-pointer border-l-2 px-5 py-4 transition-colors ${
				isActive ? 'border-l-accent bg-selected' : 'border-l-transparent'
			}${fresh ? ' animate-fresh-in' : ''}`}
			onClick={(event) => {
				if (event.defaultPrevented) return
				const card = event.currentTarget
				const found = lightbox ? imagesForClick(event, card) : null
				if (lightbox && found) {
					event.preventDefault()
					lightbox(found.images, found.index)
					return
				}
				if (onOwnControl(event.target, card)) return
				// Selecting text is not a click on the card.
				if ((window.getSelection()?.toString() ?? '') !== '') return
				const reply =
					event.target instanceof Element ? event.target.closest('[data-reply-href]') : null
				void navigate(reply?.getAttribute('data-reply-href') ?? href)
			}}
		>
			<div className="flex items-start gap-3">
				{showAuthor &&
					(isAnonymousUser(thread.author) ? (
						<span aria-hidden>
							<UserAvatar user={thread.author} />
						</span>
					) : (
						<StageLink to={`/u/${thread.author.handle}`} tabIndex={-1} aria-hidden>
							<UserAvatar user={thread.author} />
						</StageLink>
					))}
				<div className="min-w-0 flex-1">
					<div className="text-ink-weak flex min-w-0 items-center gap-x-3 text-meta">
						<MetaList>
							{showAuthor && (
								<MetaItem tone="primary" className="min-w-0 truncate">
									{isAnonymousUser(thread.author) ? (
										thread.author.displayName
									) : (
										<StageLink to={`/u/${thread.author.handle}`} className="hover:underline">
											{thread.author.displayName}
										</StageLink>
									)}
								</MetaItem>
							)}
							{category !== undefined && (
								<MetaItem className="shrink-0">
									<StageLink
										to={`/c/${category.slug}`}
										prefetch="intent"
										className="hover:text-ink-strong hover:underline"
									>
										{localizedCategory(category, i18n.locale).name}
									</StageLink>
								</MetaItem>
							)}
							<MetaItem tone="tertiary" className="shrink-0 whitespace-nowrap">
								{/* The note's own link: what keyboard and screen-reader users open it by. */}
								<StageLink
									to={href}
									prefetch="intent"
									data-thread-link
									aria-current={isActive ? 'page' : undefined}
									className="hover:text-ink-strong hover:underline"
								>
									<Timestamp iso={thread.createdAt} />
									<span className="sr-only">
										<Trans context="screen-reader suffix after a note's time">的动态</Trans>
									</span>
								</StageLink>
							</MetaItem>
						</MetaList>
						{/* A note has no title to lead with: the mark closes its line, at the card's edge. */}
						<span className="ml-auto flex shrink-0 items-center gap-1.5">
							<UnreadDot thread={thread} hidden={isActive} />
							{trailingAction}
						</span>
					</div>
					{opening !== undefined && (
						<>
							<div
								ref={body}
								className={`note-body mt-1.5${unfolded ? '' : ' note-body--folded'}${
									overflows && !unfolded ? ' note-body--fade' : ''
								}`}
							>
								<PostBody post={opening} html={opening.bodyHtml} variant="continued" />
							</div>
							{(overflows || unfolded) && (
								<button
									type="button"
									className="text-accent mt-1 cursor-pointer text-meta hover:underline"
									onClick={() => setUnfolded((open) => !open)}
								>
									{unfolded ? t`收起` : t`展开全文`}
								</button>
							)}
						</>
					)}
					{opening !== undefined && (
						<div className="mt-2 flex flex-col gap-2 empty:hidden [&>*]:px-0! [&>*]:pb-0!">
							<PostFooterSlots post={opening} />
						</div>
					)}
					<div className="-ml-2.5 flex flex-wrap items-center gap-1">
						{opening !== undefined && <PostReactionSlots post={opening} />}
						<StageLink
							to={href}
							prefetch="intent"
							className="text-ink-weak hover:text-ink-strong h-control-sm ml-2.5 flex items-center gap-1 text-meta tabular-nums"
						>
							<MessageSquare aria-hidden size={14} />
							{thread.replyCount > 0 ? thread.replyCount : t({ message: '回复', context: 'verb' })}
							{thread.replyCount > 0 && (
								<span className="sr-only">
									<Trans>条回复</Trans>
								</span>
							)}
						</StageLink>
					</div>
					{thread.latestReply !== undefined && (
						<LatestReply
							reply={thread.latestReply}
							href={appendQueryParam(href, 'floor', String(thread.latestReply.number))}
						/>
					)}
				</div>
			</div>
		</li>
	)
}

function appendQueryParam(href: string, key: string, value: string): string {
	const [base, hash] = href.split('#', 2)
	const [path, query] = (base ?? href).split('?', 2)
	const params = new URLSearchParams(query ?? '')
	params.set(key, value)
	return `${path}?${params.toString()}${hash !== undefined ? `#${hash}` : ''}`
}

/**
 * A note's newest reply under its card, quoted and cut to two lines. Its body may hold links, so
 * it is no link itself: the card's click opens the note at this reply, and the time is the link
 * keyboard and screen-reader users take.
 */
function LatestReply({ reply, href }: { reply: PostDto; href: string }) {
	return (
		<div data-reply-href={href} className="border-line mt-1 border-l-2 py-0.5 pl-3">
			<div className="text-ink-weak flex min-w-0 items-center gap-x-2 text-meta">
				<UserAvatar user={reply.author} size="sm" />
				<MetaList>
					<MetaItem tone="primary" className="min-w-0 truncate">
						{isAnonymousUser(reply.author) ? (
							reply.author.displayName
						) : (
							<StageLink to={`/u/${reply.author.handle}`} className="hover:underline">
								{reply.author.displayName}
							</StageLink>
						)}
					</MetaItem>
					<MetaItem tone="tertiary" className="shrink-0 whitespace-nowrap">
						<StageLink
							to={href}
							prefetch="intent"
							className="hover:text-ink-strong hover:underline"
						>
							<Timestamp iso={reply.createdAt} />
							<span className="sr-only">
								<Trans context="screen-reader suffix after the newest reply's time">的回复</Trans>
							</span>
						</StageLink>
					</MetaItem>
				</MetaList>
			</div>
			<div className="note-reply mt-0.5">
				<PostBody post={reply} html={reply.bodyHtml} variant="reply" />
			</div>
		</div>
	)
}

/** What the home route's action answers a note with. */
type NoteResult = { posted: string; pollWarning?: string } | { noteError: string }

/**
 * "发动态": a light box at the top of a feed, like a microblog's. It posts a note (no title, a
 * short body) to the stream through the home route's action (`intent=note`), from any page, by a
 * fetcher: the page stays where it is and learns the new note's id, so it can show it. `aside`
 * sits beside the closed box, for the way to the full topic composer: one place to write from.
 */
export function NoteComposer({
	max,
	aside,
	onPosted,
}: {
	max: number | undefined
	aside?: React.ReactNode
	/** Called once per note posted, with its id, after the lists have reloaded. */
	onPosted?: (id: string) => void
}) {
	const { t } = useLingui()
	const fetcher = useFetcher<NoteResult>({ key: 'note' })
	const submitting = fetcher.state !== 'idle'
	const [open, setOpen] = useState(false)
	// Bumped after each note, which remounts the form and so empties the box.
	const [round, setRound] = useState(0)
	const handled = useRef<string | null>(null)
	const result = fetcher.state === 'idle' ? fetcher.data : undefined
	const posted = result !== undefined && 'posted' in result ? result.posted : null
	const pollWarning =
		result !== undefined && 'pollWarning' in result ? result.pollWarning : undefined
	const error = result !== undefined && 'noteError' in result ? result.noteError : undefined
	useEffect(() => {
		if (posted === null || handled.current === posted) return
		handled.current = posted
		setOpen(false)
		setRound((n) => n + 1)
		onPosted?.(posted)
	}, [posted, onPosted])

	return (
		<Panel as="section" aria-label={t`发动态`} className="mb-4 p-3">
			{open ? (
				<fetcher.Form method="post" action="/?index" className="flex flex-col gap-2" key={round}>
					<input type="hidden" name="intent" value="note" />
					<FormError message={error} />
					<Composer
						label={t`动态内容`}
						hideLabel
						required
						maxLength={max}
						rows={3}
						placeholder={t`分享点什么…`}
						autoFocus
						draftKey="note"
						opening
						openingKind="note"
					/>
					<div className="flex items-center justify-end gap-2">
						<Button tone="ghost" size="sm" onPress={() => setOpen(false)}>
							<Trans>收起</Trans>
						</Button>
						<Button tone="primary" size="sm" type="submit" isPending={submitting}>
							<Send aria-hidden />
							<Trans context="verb">发布</Trans>
						</Button>
					</div>
				</fetcher.Form>
			) : (
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={() => setOpen(true)}
						className="bg-control text-ink-weak hover:text-ink h-control min-w-0 flex-1 cursor-text truncate rounded-[2px] px-3 text-left"
					>
						<Trans>分享点什么…</Trans>
					</button>
					{aside}
				</div>
			)}
			{!open && error !== undefined && <FormError message={error} />}
			{!open && pollWarning !== undefined && (
				<Notice tone="warning" className="mt-2">
					{pollWarning}
				</Notice>
			)}
		</Panel>
	)
}

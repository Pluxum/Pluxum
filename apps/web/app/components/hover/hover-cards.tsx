import {
	localizedCategory,
	type CategorySummaryDto,
	type PostDto,
	type ThreadDetailDto,
	type UserDto,
	type UserProfileDto,
} from '@pluxum/domain'
import { MessageSquare } from 'lucide-react'
import { useDebouncer } from '@tanstack/react-pacer'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Popover } from 'react-aria-components'
import { useLocation } from 'react-router'
import { useLingui } from '@lingui/react/macro'

import { parseFloorLocation } from '../../lib/activity'
import { withoutLeadingTitle } from '../../lib/post-html'
import { getForumJson } from '@pluxum/ui'
import { excerptOf, previewTarget, type PreviewTarget } from '../../lib/preview'
import { UserHeaderSlots } from '../../slots/slots'
import { STREAM_LABEL } from '../../lib/stream'
import { MetaItem, MetaList } from '@pluxum/ui'

/** What a preview of a thread or profile link shows. */
export type Card =
	| Readonly<{
			kind: 'thread'
			/** Null for a note: it has no title and is named by its author. */
			title: string | null
			category: Pick<CategorySummaryDto, 'name' | 'i18n'> | null
			author: string
			replies: number
			excerpt: string
	  }>
	| Readonly<{ kind: 'user'; user: UserDto; threads: number; posts: number; ghost: boolean }>

const OPEN_DELAY_MS = 350
const CLOSE_DELAY_MS = 180
const EXCERPT_CHARS = 150

/** A preview stays this long before a new hover asks again. */
export const CARD_STALE_MS = 5 * 60_000

/** Cache key shared by `HoverCards` and quote previews; distinguishes `#floor` targets. */
export function previewCacheKey(target: PreviewTarget): string {
	if (target.kind === 'user') return `u:${target.handle}`
	return target.floor !== null && target.floor > 1
		? `t:${target.ref}#${target.floor}`
		: `t:${target.ref}`
}

function findFloorPost(detail: ThreadDetailDto, floor: number): PostDto | undefined {
	for (const post of detail.posts.items) {
		if (post.number === floor) return post
		const nested = post.replies?.items.find((reply) => reply.number === floor)
		if (nested !== undefined) return nested
	}
	return undefined
}

/** The preview of a link, fetched; shared with the quote cards (`['hover-card', key]`). */
export async function loadCard(target: PreviewTarget, signal: AbortSignal): Promise<Card> {
	if (target.kind === 'user') {
		const profile = await getForumJson<UserProfileDto>(
			`/users/${encodeURIComponent(target.handle)}?pageSize=1`,
			signal,
		)
		return {
			kind: 'user',
			user: profile.user,
			threads: profile.threadCount,
			posts: profile.postCount,
			ghost: profile.ghost,
		}
	}
	const ref = encodeURIComponent(target.ref)
	let detail: ThreadDetailDto | undefined
	let floorPost: PostDto | undefined
	if (target.floor !== null && target.floor > 1) {
		try {
			const rawLoc = await getForumJson(`/threads/${ref}/floors/${target.floor}`, signal)
			const loc = parseFloorLocation(rawLoc)
			if (loc !== null) {
				const expand = loc.parentFloor !== null ? `&expand=${loc.parentFloor}` : ''
				detail = await getForumJson<ThreadDetailDto>(
					`/threads/${ref}?page=${loc.page}${expand}`,
					signal,
				)
				floorPost = findFloorPost(detail, target.floor)
			}
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') throw error
			if (signal.aborted) throw error
		}
	}
	if (detail === undefined) {
		detail = await getForumJson<ThreadDetailDto>(`/threads/${ref}?pageSize=1`, signal)
	}
	const author =
		floorPost !== undefined ? floorPost.author.displayName : detail.thread.author.displayName
	const rawBody =
		floorPost !== undefined
			? floorPost.deleted
				? ''
				: floorPost.bodyHtml
			: withoutLeadingTitle(detail.posts.items[0]?.bodyHtml ?? '', detail.thread.title)
	return {
		kind: 'thread',
		title: detail.thread.kind === 'note' ? null : detail.thread.title,
		// The stream is shown by the interface's word for notes, in the reader's language.
		category: detail.category.kind === 'stream' ? null : detail.category,
		author,
		replies: detail.thread.replyCount,
		excerpt: excerptOf(rawBody, EXCERPT_CHARS),
	}
}

/**
 * Summaries on hover for the links inside posts that lead to a thread, a floor or a profile: the
 * title, category and opening lines of the thread, or the member's counts. One delegated listener
 * serves every post; nothing is fetched until the pointer rests on a link, and touch screens,
 * which cannot hover, are left alone.
 */
export function HoverCards() {
	const { t, i18n } = useLingui()
	const location = useLocation()
	const [open, setOpen] = useState<{
		anchor: HTMLAnchorElement
		target: PreviewTarget
		locationKey: string
	} | null>(null)
	const openRef = useRef(open)
	const locationKeyRef = useRef(location.key)
	useEffect(() => {
		openRef.current = open
	}, [open])
	useEffect(() => {
		locationKeyRef.current = location.key
	}, [location.key])
	const anchorRef = useRef<HTMLAnchorElement | null>(null)
	const popoverRef = useRef<HTMLDivElement | null>(null)
	const [displayed, setDisplayed] = useState<{
		card: Card
		floor: number | null
		locationKey: string
	} | null>(null)
	const updateOpen = useCallback(
		(next: { anchor: HTMLAnchorElement; target: PreviewTarget; locationKey: string } | null) => {
			if (next !== null) anchorRef.current = next.anchor
			setOpen(next)
		},
		[],
	)
	// Opening waits for the pointer to rest on a link, closing gives it time to reach the card;
	// either replaces the other while it waits.
	const schedule = useDebouncer(updateOpen, {
		wait: (debouncer) =>
			debouncer.store.state.lastArgs?.[0] == null ? CLOSE_DELAY_MS : OPEN_DELAY_MS,
	})
	const { maybeExecute, cancel } = schedule
	const closeNow = useCallback(() => {
		cancel()
		setOpen(null)
	}, [cancel])

	useEffect(() => {
		const linkOf = (event: Event): HTMLAnchorElement | null => {
			const element = event.target
			if (!(element instanceof Element)) return null
			const anchor = element.closest('a')
			// A link drawn as a quote card already shows what the preview would.
			if (anchor?.dataset.quoteCard !== undefined) return null
			return anchor?.closest('.post-body') ? anchor : null
		}
		const canHover = window.matchMedia('(hover: hover)').matches
		const onOver = (event: MouseEvent) => {
			const anchor = linkOf(event)
			if (anchor === null) return
			if (
				openRef.current?.anchor === anchor &&
				event.relatedTarget instanceof Node &&
				anchor.contains(event.relatedTarget)
			) {
				cancel()
				return
			}
			const target = previewTarget(anchor.href, window.location.origin)
			if (target === null) return
			maybeExecute({ anchor, target, locationKey: locationKeyRef.current })
		}
		const onOut = (event: MouseEvent) => {
			const anchor = linkOf(event)
			if (anchor === null) return
			if (event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget)) return
			// A quick pointer goes from the link straight onto the card. React has told the card so
			// already, during this same event, so closing now would have nothing left to stop it.
			if (
				event.relatedTarget instanceof Node &&
				popoverRef.current?.parentElement?.contains(event.relatedTarget)
			) {
				cancel()
				return
			}
			maybeExecute(null)
		}
		const onFocusIn = (event: FocusEvent) => {
			const anchor = linkOf(event)
			if (anchor === null || !anchor.matches(':focus-visible')) return
			const target = previewTarget(anchor.href, window.location.origin)
			if (target === null) return
			maybeExecute({ anchor, target, locationKey: locationKeyRef.current })
		}
		const onFocusOut = (event: FocusEvent) => {
			const anchor = linkOf(event)
			if (anchor === null) return
			if (event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget)) return
			if (event.relatedTarget instanceof Node && popoverRef.current?.contains(event.relatedTarget))
				return
			maybeExecute(null)
		}
		const onScroll = (event: Event) => {
			if (openRef.current === null) return
			if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return
			closeNow()
		}
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && openRef.current !== null) {
				event.preventDefault()
				event.stopPropagation()
				closeNow()
			}
		}
		if (canHover) {
			document.addEventListener('mouseover', onOver)
			document.addEventListener('mouseout', onOut)
		}
		document.addEventListener('focusin', onFocusIn)
		document.addEventListener('focusout', onFocusOut)
		window.addEventListener('scroll', onScroll, { capture: true, passive: true })
		window.addEventListener('keydown', onKeyDown, true)
		return () => {
			cancel()
			if (canHover) {
				document.removeEventListener('mouseover', onOver)
				document.removeEventListener('mouseout', onOut)
			}
			document.removeEventListener('focusin', onFocusIn)
			document.removeEventListener('focusout', onFocusOut)
			window.removeEventListener('scroll', onScroll, { capture: true })
			window.removeEventListener('keydown', onKeyDown, true)
		}
	}, [maybeExecute, cancel, closeNow])

	const activeOpen = open !== null && open.locationKey === location.key ? open : null
	const key = activeOpen === null ? null : previewCacheKey(activeOpen.target)
	const target = activeOpen?.target
	const preview = useQuery({
		queryKey: ['hover-card', key],
		queryFn: ({ signal }) => (target === undefined ? null : loadCard(target, signal)),
		enabled: key !== null,
		staleTime: CARD_STALE_MS,
		retry: false,
	})
	const shown = preview.data ?? null
	const openFloor = activeOpen?.target.kind === 'thread' ? activeOpen.target.floor : null
	if (
		activeOpen !== null &&
		shown !== null &&
		(displayed?.card !== shown ||
			displayed.floor !== openFloor ||
			displayed.locationKey !== location.key)
	) {
		setDisplayed({ card: shown, floor: openFloor, locationKey: location.key })
	}
	if (displayed === null) return null
	const shownCard = displayed.card
	// Named locals: a member expression inside `t` would become an anonymous `{0}` placeholder.
	const noteAuthor = shownCard.kind === 'thread' ? shownCard.author : ''
	const floor = displayed.floor
	const threads = shownCard.kind === 'user' ? shownCard.threads : 0
	const posts = shownCard.kind === 'user' ? shownCard.posts : 0
	const popoverOpen =
		activeOpen !== null && shown !== null && displayed.locationKey === activeOpen.locationKey
	return (
		<Popover
			isOpen={popoverOpen}
			onOpenChange={(isOpen) => {
				if (!isOpen) closeNow()
			}}
			isNonModal
			triggerRef={anchorRef}
			placement="bottom start"
			offset={6}
			shouldCloseOnInteractOutside={() => true}
			className="popover-motion border-line bg-panel shadow-overlay w-[320px] max-w-[calc(100vw-1rem)] rounded-[2px] border"
		>
			<div
				ref={popoverRef}
				role="dialog"
				aria-label={t`链接预览`}
				className="flex flex-col gap-1.5 p-3"
				onMouseEnter={cancel}
				onMouseLeave={() => maybeExecute(null)}
			>
				{shownCard.kind === 'thread' ? (
					<>
						<p className="text-ink-strong leading-snug font-bold break-words">
							{shownCard.title ?? t`${noteAuthor} 的动态`}
						</p>
						<MetaList className="text-ink-weak flex-wrap text-meta">
							<MetaItem tone="primary">{shownCard.author}</MetaItem>
							<MetaItem>
								{shownCard.category === null
									? i18n._(STREAM_LABEL)
									: localizedCategory(shownCard.category, i18n.locale).name}
							</MetaItem>
							<MetaItem tone="tertiary" className="flex items-center gap-1">
								<MessageSquare aria-hidden size={12} />
								{shownCard.replies}
							</MetaItem>
							{floor !== null && <MetaItem tone="tertiary">{t`指向第 ${floor} 楼`}</MetaItem>}
						</MetaList>
						{shownCard.excerpt !== '' && (
							<p className="text-ink line-clamp-4 leading-relaxed break-words">
								{shownCard.excerpt}
							</p>
						)}
					</>
				) : (
					<>
						<p className="text-ink-strong font-bold">{shownCard.user.displayName}</p>
						{shownCard.ghost ? (
							<p className="text-ink-weak text-meta">@{shownCard.user.handle}</p>
						) : (
							<>
								<MetaList className="text-ink-weak flex-wrap text-meta tabular-nums">
									<MetaItem>@{shownCard.user.handle}</MetaItem>
									<MetaItem tone="tertiary">{t`${threads} 主题`}</MetaItem>
									<MetaItem tone="tertiary">{t`${posts} 回复`}</MetaItem>
								</MetaList>
								<UserHeaderSlots user={shownCard.user} compact />
							</>
						)}
					</>
				)}
			</div>
		</Popover>
	)
}

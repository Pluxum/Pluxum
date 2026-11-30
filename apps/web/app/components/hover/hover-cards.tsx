import type { ThreadDetailDto, UserDto, UserProfileDto } from '@pluxum/domain'
import { MessageSquare } from 'lucide-react'
import { useDebouncer } from '@tanstack/react-pacer'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Popover } from 'react-aria-components'
import { useLingui } from '@lingui/react/macro'

import { withoutLeadingTitle } from '../../lib/post-html'
import { getForumJson } from '../../lib/query'
import { excerptOf, previewTarget, type PreviewTarget } from '../../lib/preview'
import { UserHeaderSlots } from '../../slots/slots'
import { STREAM_LABEL } from '../../lib/stream'

/** What a preview of a thread or profile link shows. */
export type Card =
	| Readonly<{
			kind: 'thread'
			/** Null for a note: it has no title and is named by its author. */
			title: string | null
			category: string | null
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
	const detail = await getForumJson<ThreadDetailDto>(
		`/threads/${encodeURIComponent(target.ref)}?pageSize=1`,
		signal,
	)
	return {
		kind: 'thread',
		title: detail.thread.kind === 'note' ? null : detail.thread.title,
		// The stream is shown by the interface's word for notes, in the reader's language.
		category: detail.category.kind === 'stream' ? null : detail.category.name,
		author: detail.thread.author.displayName,
		replies: detail.thread.replyCount,
		excerpt: excerptOf(
			withoutLeadingTitle(detail.posts.items[0]?.bodyHtml ?? '', detail.thread.title),
			EXCERPT_CHARS,
		),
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
	const [open, setOpen] = useState<{ anchor: HTMLAnchorElement; target: PreviewTarget } | null>(
		null,
	)
	const anchorRef = useRef<HTMLAnchorElement | null>(null)
	const [displayed, setDisplayed] = useState<{ card: Card; floor: number | null } | null>(null)
	const updateOpen = useCallback(
		(next: { anchor: HTMLAnchorElement; target: PreviewTarget } | null) => {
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

	useEffect(() => {
		if (!window.matchMedia('(hover: hover)').matches) return undefined
		const linkOf = (event: Event): HTMLAnchorElement | null => {
			const element = event.target
			if (!(element instanceof Element)) return null
			const anchor = element.closest('a')
			// A link drawn as a quote card already shows what the preview would.
			if (anchor?.dataset.quoteCard !== undefined) return null
			return anchor?.closest('.post-body') ? anchor : null
		}
		const onOver = (event: MouseEvent) => {
			const anchor = linkOf(event)
			if (anchor === null) return
			const target = previewTarget(anchor.href, window.location.origin)
			if (target === null) return
			maybeExecute({ anchor, target })
		}
		const onOut = (event: MouseEvent) => {
			if (linkOf(event) === null) return
			maybeExecute(null)
		}
		document.addEventListener('mouseover', onOver)
		document.addEventListener('mouseout', onOut)
		return () => {
			cancel()
			document.removeEventListener('mouseover', onOver)
			document.removeEventListener('mouseout', onOut)
		}
	}, [maybeExecute, cancel])

	const key =
		open === null
			? null
			: open.target.kind === 'user'
				? `u:${open.target.handle}`
				: `t:${open.target.ref}`
	const target = open?.target
	const preview = useQuery({
		queryKey: ['hover-card', key],
		queryFn: ({ signal }) => (target === undefined ? null : loadCard(target, signal)),
		enabled: key !== null,
		staleTime: CARD_STALE_MS,
		retry: false,
	})
	const shown = preview.data ?? null
	const openFloor = open?.target.kind === 'thread' ? open.target.floor : null
	if (
		open !== null &&
		shown !== null &&
		(displayed?.card !== shown || displayed.floor !== openFloor)
	) {
		setDisplayed({ card: shown, floor: openFloor })
	}
	if (displayed === null) return null
	const shownCard = displayed.card
	// Named locals: a member expression inside `t` would become an anonymous `{0}` placeholder.
	const noteAuthor = shownCard.kind === 'thread' ? shownCard.author : ''
	const floor = displayed.floor
	const threads = shownCard.kind === 'user' ? shownCard.threads : 0
	const posts = shownCard.kind === 'user' ? shownCard.posts : 0
	return (
		<Popover
			isOpen={open !== null && shown !== null}
			isNonModal
			triggerRef={anchorRef}
			placement="bottom start"
			offset={6}
			shouldCloseOnInteractOutside={() => false}
			className="popover-motion border-line bg-panel shadow-overlay w-[320px] max-w-[calc(100vw-1rem)] rounded-[2px] border"
		>
			<div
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
						<p className="text-ink-weak flex flex-wrap items-center gap-x-2 text-meta">
							<span>{shownCard.category ?? i18n._(STREAM_LABEL)}</span>
							<span aria-hidden>·</span>
							<span>{shownCard.author}</span>
							<span className="flex items-center gap-1 tabular-nums">
								<MessageSquare aria-hidden size={12} />
								{shownCard.replies}
							</span>
							{floor !== null && <span>{t`指向第 ${floor} 楼`}</span>}
						</p>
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
								<p className="text-ink-weak text-meta tabular-nums">
									@{shownCard.user.handle} · {t`${threads} 主题`} · {t`${posts} 回复`}
								</p>
								<UserHeaderSlots user={shownCard.user} compact />
							</>
						)}
					</>
				)}
			</div>
		</Popover>
	)
}

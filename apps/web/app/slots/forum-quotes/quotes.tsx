import type { ThreadDto } from '@pluxum/domain'
import { Modal } from '@heroui/react'
import { useQuery } from '@tanstack/react-query'
import { MessageSquare, Send } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Composer } from '../../components/composer/composer'
import {
	CARD_STALE_MS,
	loadCard,
	previewCacheKey,
	type Card,
} from '../../components/hover/hover-cards'
import { StageLink, useStageNavigate } from '../../components/stage/stage'
import { Button } from '../../components/ui/button'
import { FormError, MetaItem, MetaList } from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { previewTarget, type PreviewTarget } from '../../lib/preview'
import { getForumJson } from '../../lib/query'
import { STREAM_LABEL } from '../../lib/stream'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-quotes'

/** What the home route's action answers a note with. */
type NoteResult = { posted: string } | { noteError: string }

type QuotingPost = Readonly<{
	postId: string
	threadRef: string
	threadKind: 'topic' | 'note'
	threadTitle: string
	floor: number
	author: Readonly<{ displayName: string }> | null
	excerpt: string
}>

/** How many posts quote a thread. Plugin data crosses the API untyped, so it is checked here. */
function quotedByOf(thread: ThreadDto): number {
	const value = thread.ext[EXT_ID]
	if (typeof value !== 'object' || value === null || !('quotedBy' in value)) return 0
	return typeof value.quotedBy === 'number' ? value.quotedBy : 0
}

function isQuotingPost(value: unknown): value is QuotingPost {
	return (
		typeof value === 'object' &&
		value !== null &&
		'postId' in value &&
		typeof value.postId === 'string' &&
		'threadRef' in value &&
		typeof value.threadRef === 'string' &&
		'floor' in value &&
		typeof value.floor === 'number' &&
		'excerpt' in value &&
		typeof value.excerpt === 'string'
	)
}

/** Brackets would end the link text early. */
function linkText(text: string): string {
	return text.replaceAll(/[[\]]/g, '')
}

/**
 * `post.actions`: 「转发」 in a post's menu, for members who may post notes. It opens a box for a
 * comment over a card of the floor (the thread, for the opening post); the note it posts is the
 * comment with the floor's link as a paragraph of its own, which shows as that card. Once posted,
 * the new note opens.
 */
export function ForwardAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t } = useLingui()
	const meta = useRouteLoaderData<typeof rootLoader>('root')?.meta
	const context = useThreadContext()
	const fetcher = useFetcher<NoteResult>()
	const navigate = useStageNavigate()
	const [open, setOpen] = useState(false)
	const available = context !== null && !post.deleted && meta?.viewer.can.postNote === true
	const openDialog = useCallback(() => setOpen(true), [])

	useEffect(() => {
		setMenuItems(available ? [{ id: 'forward', label: t`转发`, onAction: openDialog }] : [])
	}, [available, openDialog, setMenuItems, t])

	const result = fetcher.state === 'idle' ? fetcher.data : undefined
	const posted = result !== undefined && 'posted' in result ? result.posted : null
	const error = result !== undefined && 'noteError' in result ? result.noteError : undefined
	useEffect(() => {
		// The new note's page replaces this one, and the dialog with it.
		if (posted !== null) void navigate(`/t/${posted}`)
	}, [posted, navigate])

	if (!available) return null
	const { thread } = context
	const path = post.number === 1 ? `/t/${thread.ref}` : `/t/${thread.ref}/${post.number}`
	const name =
		thread.kind === 'topic'
			? post.number === 1
				? thread.title
				: `${thread.title} #${post.number}`
			: `${post.author.displayName} #${post.number}`
	const link = `[${linkText(name)}](${path})`
	const target: PreviewTarget = {
		kind: 'thread',
		ref: thread.ref,
		floor: post.number === 1 ? null : post.number,
	}
	const submit = (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		const form = new FormData(event.currentTarget)
		const comment = form.get('comment')
		const words = typeof comment === 'string' ? comment.trim() : ''
		void fetcher.submit(
			{ intent: 'note', body: words === '' ? link : `${words}\n\n${link}` },
			{ method: 'post', action: '/?index' },
		)
	}

	return (
		<Modal isOpen={open} onOpenChange={setOpen}>
			<Modal.Backdrop isKeyboardDismissDisabled={false}>
				<Modal.Container size="lg">
					<Modal.Dialog>
						<KeyboardScope>
							<form onSubmit={submit} className="flex flex-col gap-3">
								<Modal.Header>
									<Modal.Heading className="text-ink-strong text-heading font-bold">
										<Trans>转发</Trans>
									</Modal.Heading>
								</Modal.Header>
								<Modal.Body className="flex flex-col gap-2">
									<FormError message={error} />
									<Composer
										name="comment"
										label={t`动态内容`}
										hideLabel
										maxLength={
											meta === undefined || meta === null
												? undefined
												: Math.max(0, meta.limits.noteBodyMax - link.length - 2)
										}
										rows={3}
										placeholder={t`说点什么…`}
										autoFocus
									/>
									<QuotePreview target={target} />
								</Modal.Body>
								<Modal.Footer className="flex justify-end gap-2">
									<Button tone="ghost" size="sm" onPress={() => setOpen(false)}>
										<Trans>取消</Trans>
									</Button>
									<Button
										tone="primary"
										size="sm"
										type="submit"
										isPending={fetcher.state !== 'idle'}
									>
										<Send aria-hidden />
										<Trans context="verb">发布</Trans>
									</Button>
								</Modal.Footer>
							</form>
						</KeyboardScope>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	)
}

/** `thread.sidebar`: 「被引用」, the newest posts that link to this thread. */
export function QuotedBySidebar({ thread }: SlotProps['thread.sidebar']) {
	const { t } = useLingui()
	const count = quotedByOf(thread)
	const loaded = useQuery({
		queryKey: [EXT_ID, 'quoted-by', thread.id, count],
		queryFn: async ({ signal }) => {
			const body = await getForumJson<{ items?: unknown }>(
				`/ext/${EXT_ID}/quoted-by?threadId=${encodeURIComponent(thread.id)}`,
				signal,
			)
			return Array.isArray(body.items) ? body.items.filter(isQuotingPost) : []
		},
		enabled: count > 0,
	})
	const items = loaded.data ?? []
	if (count === 0 || items.length === 0) return null
	return (
		<nav aria-label={t`被引用`} className="flex flex-col gap-2">
			<p className="section-label">
				<Trans>被引用</Trans>
			</p>
			<ul className="-mx-2 flex flex-col gap-1">
				{items.map((item) => {
					const noteAuthor = item.author?.displayName ?? t`一位成员`
					return (
						<li key={item.postId}>
							<StageLink
								to={`/t/${item.threadRef}/${item.floor}`}
								className="hover:bg-hover block rounded-[2px] px-2 py-1.5 text-meta leading-snug transition-colors"
							>
								<span className="text-ink-strong block truncate">
									{item.threadKind === 'topic' && item.threadTitle !== ''
										? item.threadTitle
										: t`${noteAuthor} 的动态`}
								</span>
								<MetaList as="span" className="text-micro">
									<MetaItem tone="primary" className="shrink-0">
										{noteAuthor}
									</MetaItem>
									{item.excerpt !== '' && (
										<MetaItem tone="tertiary" className="min-w-0 truncate">
											{item.excerpt}
										</MetaItem>
									)}
								</MetaList>
							</StageLink>
						</li>
					)
				})}
			</ul>
		</nav>
	)
}

type Host = Readonly<{
	id: number
	anchor: HTMLAnchorElement
	/** The link's own words, moved into a span that is hidden once the card shows. */
	text: HTMLElement
	container: HTMLElement
	target: PreviewTarget
}>

let nextHostId = 1

/**
 * The links in rendered posts that stand alone in their paragraph and lead to a thread of this
 * site. Each one's text is moved into a span of its own, and an empty container is put beside it
 * for the card; posts that render again bring their plain links back, and are scanned again.
 */
function scanHosts(known: readonly Host[]): Host[] {
	const hosts: Host[] = []
	for (const paragraph of document.querySelectorAll<HTMLParagraphElement>('.post-body p')) {
		const anchor = paragraph.firstElementChild
		if (!(anchor instanceof HTMLAnchorElement) || paragraph.childElementCount !== 1) continue
		if (paragraph.textContent?.trim() !== anchor.textContent?.trim()) continue
		const target = previewTarget(anchor.href, window.location.origin)
		if (target?.kind !== 'thread') continue
		const existing = known.find((host) => host.anchor === anchor)
		if (existing !== undefined && anchor.contains(existing.container)) {
			hosts.push(existing)
			continue
		}
		const text = document.createElement('span')
		text.append(...anchor.childNodes)
		const container = document.createElement('span')
		container.className = 'block'
		anchor.append(text, container)
		anchor.dataset.quoteCard = ''
		hosts.push({ id: nextHostId++, anchor, text, container, target })
	}
	return hosts
}

/**
 * `post.embeds`: draws a link that stands alone in its paragraph and leads to a thread of this
 * site as a card: title, category, author and opening words, from the same data as the hover
 * preview. Mounted once per page; it watches the page for posts as they appear.
 */
export function QuoteCards() {
	const [hosts, setHosts] = useState<readonly Host[]>([])
	useEffect(() => {
		let frame = 0
		let known: readonly Host[] = []
		const scan = () => {
			frame = 0
			const next = scanHosts(known)
			const same = next.length === known.length && next.every((host, i) => host === known[i])
			if (same) return
			known = next
			setHosts(next)
		}
		const observer = new MutationObserver(() => {
			if (frame === 0) frame = requestAnimationFrame(scan)
		})
		observer.observe(document.body, { childList: true, subtree: true })
		scan()
		return () => {
			observer.disconnect()
			if (frame !== 0) cancelAnimationFrame(frame)
		}
	}, [])
	return hosts.map((host) =>
		createPortal(
			<QuoteCard target={host.target} text={host.text} />,
			host.container,
			String(host.id),
		),
	)
}

/** The card of the floor being reposted, under the comment box. */
function QuotePreview({ target }: { target: PreviewTarget }) {
	const shown = useCard(target)
	if (shown?.kind !== 'thread') return null
	return <CardBody card={shown} floor={target.kind === 'thread' ? target.floor : null} />
}

function useCard(target: PreviewTarget): Card | undefined {
	const key = previewCacheKey(target)
	return useQuery({
		queryKey: ['hover-card', key],
		queryFn: ({ signal }) => loadCard(target, signal),
		staleTime: CARD_STALE_MS,
		retry: false,
	}).data
}

function QuoteCard({ target, text }: { target: PreviewTarget; text: HTMLElement }) {
	const shown = useCard(target)
	const ready = shown?.kind === 'thread'
	// Until it loads, or when the thread is gone or hidden, the link shows as its words.
	useEffect(() => {
		text.classList.toggle('sr-only', ready)
	}, [text, ready])
	if (shown?.kind !== 'thread') return null
	return <CardBody card={shown} floor={target.kind === 'thread' ? target.floor : null} />
}

function CardBody({
	card,
	floor,
}: {
	card: Extract<Card, Readonly<{ kind: 'thread' }>>
	floor: number | null
}) {
	const { t, i18n } = useLingui()
	const noteAuthor = card.author
	return (
		<span className="border-line bg-page hover:border-ink-weak text-ink my-1 flex max-w-xl flex-col gap-1 rounded-[2px] border px-3 py-2.5 text-ui leading-normal no-underline transition-colors">
			<span className="text-ink-strong text-title leading-snug font-bold break-words">
				{card.title ?? t`${noteAuthor} 的动态`}
				{floor !== null && floor > 1 && (
					<span className="text-ink-weak ml-1.5 font-normal tabular-nums">#{floor}</span>
				)}
			</span>
			<MetaList as="span" className="flex-wrap text-meta">
				<MetaItem tone="primary">{card.author}</MetaItem>
				<MetaItem>{card.category ?? i18n._(STREAM_LABEL)}</MetaItem>
				<MetaItem tone="tertiary" className="flex items-center gap-1">
					<MessageSquare aria-hidden size={12} />
					{card.replies}
				</MetaItem>
			</MetaList>
			{card.excerpt !== '' && (
				<span className="text-ink text-ui line-clamp-3 leading-relaxed break-words">
					{card.excerpt}
				</span>
			)}
		</span>
	)
}

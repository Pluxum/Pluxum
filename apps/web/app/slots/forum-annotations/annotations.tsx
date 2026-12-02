import type { I18n } from '@lingui/core'
import { t as tm } from '@lingui/core/macro'
import { ChevronDown, MessageSquareQuote, Trash2, X } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button, IconButton } from '../../components/ui/button'
import { FormError, Timestamp } from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import { getForumJson } from '../../lib/query'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-annotations'
const QUOTE_MAX = 300
const BODY_MAX = 1000

type AnnotationItem = Readonly<{
	id: string
	threadId: string
	postId: string
	quoteText: string
	prefix: string
	suffix: string
	body: string
	author: Readonly<{ id: string; handle: string; displayName: string }> | null
	createdAt: string
	canDelete: boolean
}>

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function annotationCountOf(ext: Record<string, unknown>): number {
	const value = ext[EXT_ID]
	if (!record(value) || typeof value.count !== 'number') return 0
	return value.count
}

function parseAnnotations(raw: unknown): AnnotationItem[] {
	if (!record(raw) || !Array.isArray(raw.items)) return []
	return raw.items.flatMap((entry: unknown) => {
		if (
			!record(entry) ||
			typeof entry.id !== 'string' ||
			typeof entry.threadId !== 'string' ||
			typeof entry.postId !== 'string' ||
			typeof entry.quoteText !== 'string' ||
			typeof entry.prefix !== 'string' ||
			typeof entry.suffix !== 'string' ||
			typeof entry.body !== 'string' ||
			typeof entry.createdAt !== 'string' ||
			typeof entry.canDelete !== 'boolean'
		) {
			return []
		}
		const author =
			record(entry.author) &&
			typeof entry.author.id === 'string' &&
			typeof entry.author.handle === 'string' &&
			typeof entry.author.displayName === 'string'
				? {
						id: entry.author.id,
						handle: entry.author.handle,
						displayName: entry.author.displayName,
					}
				: null
		return [
			{
				id: entry.id,
				threadId: entry.threadId,
				postId: entry.postId,
				quoteText: entry.quoteText,
				prefix: entry.prefix,
				suffix: entry.suffix,
				body: entry.body,
				author,
				createdAt: entry.createdAt,
				canDelete: entry.canDelete,
			},
		]
	})
}

async function postExtJson(
	i18n: I18n,
	action: string,
	payload: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
	const res = await fetch(`/api/forum/ext/${EXT_ID}/${action}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json' },
		credentials: 'same-origin',
		body: JSON.stringify(payload),
	})
	if (res.ok) return { ok: true }
	try {
		const data: unknown = await res.json()
		const localized = apiErrorTextOfBody(i18n, data)
		if (localized !== null) return { ok: false, error: localized }
		if (record(data) && typeof data.message === 'string') return { ok: false, error: data.message }
	} catch {
		// Fall through to localized fallback.
	}
	return { ok: false, error: tm(i18n)`操作失败，请重试` }
}

/** `post.footer`: shows annotation count and expands inline highlight comments for this post. */
export function AnnotationFooter({ post }: SlotProps['post.footer']) {
	const { t, i18n } = useLingui()
	const context = useThreadContext()
	const queryClient = useQueryClient()
	const revalidator = useRevalidator()
	const [open, setOpen] = useState(false)
	const [busyId, setBusyId] = useState<string | null>(null)
	const [deleteError, setDeleteError] = useState<string | undefined>(undefined)

	const threadId = context?.thread.id
	const count = annotationCountOf(post.ext)
	const listQuery = useQuery({
		queryKey: [EXT_ID, 'list', threadId],
		enabled: threadId !== undefined && open,
		queryFn: async ({ signal }) =>
			parseAnnotations(
				await getForumJson(
					`/ext/${EXT_ID}/list?threadId=${encodeURIComponent(threadId ?? '')}`,
					signal,
				),
			),
	})

	if (threadId === undefined || (count === 0 && !open)) return null

	const items = (listQuery.data ?? []).filter((item) => item.postId === post.id)
	const handleDelete = async (id: string) => {
		setBusyId(id)
		setDeleteError(undefined)
		const res = await postExtJson(i18n, 'delete', { id })
		setBusyId(null)
		if (res.ok) {
			await queryClient.invalidateQueries({ queryKey: [EXT_ID, 'list', threadId] })
			void revalidator.revalidate()
		} else {
			setDeleteError(res.error)
		}
	}

	return (
		<div data-annotation-count={count > 0 ? count : undefined} className="px-4 pb-3 lg:px-5">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
				className="text-ink-weak hover:text-ink-strong hover:bg-hover h-control-sm -ml-2 inline-flex cursor-pointer items-center gap-1.5 rounded-[2px] px-2 text-meta transition-colors"
			>
				<MessageSquareQuote aria-hidden size={13} />
				<span>{t`${count} 条划词批注`}</span>
				<ChevronDown
					aria-hidden
					size={13}
					className={`transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
				/>
			</button>
			<div
				className={`grid transition-[grid-template-rows,opacity] duration-200 ease-[var(--stage-ease)] ${
					open ? 'mt-2 grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
				}`}
			>
				<div className="min-h-0 overflow-hidden" inert={!open}>
					<div className="border-line bg-control/40 flex flex-col gap-2 rounded-[2px] border p-2.5">
						<FormError message={deleteError} />
						{listQuery.isLoading ? (
							<p className="text-ink-weak text-meta">
								<Trans>加载中…</Trans>
							</p>
						) : items.length === 0 ? (
							<p className="text-ink-weak text-meta">
								<Trans>暂无划词批注</Trans>
							</p>
						) : (
							items.map((item) => (
								<div
									key={item.id}
									className="border-line-soft border-b pb-2 last:border-b-0 last:pb-0"
								>
									<blockquote className="border-accent/60 text-ink-weak border-l-2 pl-2 text-meta italic break-words [overflow-wrap:anywhere]">
										{item.prefix !== '' ? `…${item.prefix}` : ''}
										<span className="text-ink-strong font-bold">{item.quoteText}</span>
										{item.suffix !== '' ? `${item.suffix}…` : ''}
									</blockquote>
									<div className="mt-1 flex items-start justify-between gap-2">
										<div className="min-w-0 flex-1 text-ui">
											<p className="text-ink break-words [overflow-wrap:anywhere]">{item.body}</p>
											<p className="text-ink-weak mt-0.5 text-meta">
												{item.author?.displayName ?? t`已注销成员`} ·{' '}
												<Timestamp iso={item.createdAt} />
											</p>
										</div>
										{item.canDelete && (
											<IconButton
												label={t`删除批注`}
												size="sm"
												isPending={busyId === item.id}
												onPress={() => handleDelete(item.id)}
											>
												<Trash2 aria-hidden />
											</IconButton>
										)}
									</div>
								</div>
							))
						)}
					</div>
				</div>
			</div>
		</div>
	)
}

type HighlightRegistryLike = {
	set(name: string, highlight: unknown): void
	delete(name: string): boolean
}

function getHighlightApi(): {
	highlights: HighlightRegistryLike
	HighlightCtor: new (...ranges: AbstractRange[]) => unknown
} | null {
	if (typeof window === 'undefined' || typeof CSS === 'undefined') return null
	const rawHighlights: unknown = Reflect.get(CSS, 'highlights')
	const rawCtor: unknown = Reflect.get(window, 'Highlight')
	if (
		typeof rawHighlights !== 'object' ||
		rawHighlights === null ||
		typeof Reflect.get(rawHighlights, 'set') !== 'function' ||
		typeof Reflect.get(rawHighlights, 'delete') !== 'function' ||
		typeof rawCtor !== 'function'
	) {
		return null
	}
	return {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- guarded above via Reflect checks.
		highlights: rawHighlights as HighlightRegistryLike,
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- guarded above via typeof === 'function'.
		HighlightCtor: rawCtor as new (...ranges: AbstractRange[]) => unknown,
	}
}

function findQuoteRange(
	postEl: Element,
	quoteText: string,
	prefix = '',
	suffix = '',
): Range | null {
	const needle = quoteText.replaceAll(/\s+/gu, ' ').trim()
	if (needle === '') return null
	const walker = document.createTreeWalker(postEl, NodeFilter.SHOW_TEXT)
	const chunks: Array<{ node: Text; rawStart: number; rawEnd: number }> = []
	let raw = ''
	for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
		if (!(current instanceof Text)) continue
		const text = current.textContent ?? ''
		if (text === '') continue
		chunks.push({ node: current, rawStart: raw.length, rawEnd: raw.length + text.length })
		raw += text
	}
	if (chunks.length === 0) return null

	let norm = ''
	const normToRaw: number[] = []
	let pendingSpace = false
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i] ?? ''
		if (/\s/u.test(ch)) {
			if (norm.length > 0) pendingSpace = true
		} else {
			if (pendingSpace) {
				norm += ' '
				normToRaw.push(i)
				pendingSpace = false
			}
			norm += ch
			normToRaw.push(i)
		}
	}

	const normPrefix = prefix.replaceAll(/\s+/gu, ' ').trim()
	const normSuffix = suffix.replaceAll(/\s+/gu, ' ').trim()
	let normIdx = -1
	let bestScore = -1
	let searchFrom = 0
	for (;;) {
		const candidate = norm.indexOf(needle, searchFrom)
		if (candidate < 0) break
		let score = 0
		if (normPrefix !== '') {
			const before = norm.slice(Math.max(0, candidate - normPrefix.length), candidate)
			if (before === normPrefix) score += normPrefix.length + 10
			else if (before.endsWith(normPrefix.slice(-8))) score += 4
		}
		if (normSuffix !== '') {
			const afterStart = candidate + needle.length
			const after = norm.slice(afterStart, afterStart + normSuffix.length)
			if (after === normSuffix) score += normSuffix.length + 10
			else if (after.startsWith(normSuffix.slice(0, 8))) score += 4
		}
		if (score > bestScore) {
			bestScore = score
			normIdx = candidate
		}
		searchFrom = candidate + Math.max(1, needle.length)
	}
	if (normIdx < 0) return null
	const rawStart = normToRaw[normIdx]
	const lastCharRaw = normToRaw[normIdx + needle.length - 1]
	if (rawStart === undefined || lastCharRaw === undefined) return null
	const rawEnd = lastCharRaw + 1

	const startChunk = chunks.find((c) => rawStart >= c.rawStart && rawStart < c.rawEnd)
	const endChunk = chunks.find((c) => rawEnd > c.rawStart && rawEnd <= c.rawEnd)
	if (!startChunk || !endChunk) return null
	try {
		const range = document.createRange()
		range.setStart(startChunk.node, rawStart - startChunk.rawStart)
		range.setEnd(endChunk.node, rawEnd - endChunk.rawStart)
		return range
	} catch {
		return null
	}
}

function popoverBounds(anchorEl: Element | null): {
	minTop: number
	maxBottom: number
	minLeft: number
	maxRight: number
} {
	let minTop = 12
	let maxBottom = window.innerHeight - 12
	let minLeft = 12
	let maxRight = window.innerWidth - 12
	const pane = anchorEl?.closest('.group\\/detail, [data-list-pane]')
	if (pane instanceof Element) {
		const paneRect = pane.getBoundingClientRect()
		const bar = pane.querySelector<HTMLElement>('.lg\\:pane-bar')
		const barBottom =
			bar !== null && bar.offsetParent !== null ? bar.getBoundingClientRect().bottom : paneRect.top
		minTop = Math.max(minTop, barBottom + 8)
		maxBottom = Math.min(maxBottom, paneRect.bottom - 12)
		minLeft = Math.max(minLeft, paneRect.left + 12)
		maxRight = Math.min(maxRight, paneRect.right - 12)
	} else {
		const header = document.querySelector<HTMLElement>('header')
		if (header !== null) {
			minTop = Math.max(minTop, header.getBoundingClientRect().bottom + 8)
		}
	}
	return { minTop, maxBottom, minLeft, maxRight }
}

function popoverPosition(
	rect: DOMRect,
	composing: boolean,
	anchorEl: Element | null,
): { x: number; y: number; visible: boolean } {
	const { minTop, maxBottom, minLeft, maxRight } = popoverBounds(anchorEl)
	if (
		(rect.width === 0 && rect.height === 0) ||
		rect.bottom < minTop - 16 ||
		rect.top > maxBottom + 16
	) {
		return { x: 0, y: 0, visible: false }
	}
	const estimatedHeight = composing ? 228 : 48
	const popoverWidth = Math.min(304, Math.max(220, maxRight - minLeft))
	const x = Math.min(Math.max(minLeft, rect.left), Math.max(minLeft, maxRight - popoverWidth))
	const below = rect.bottom + 8
	const above = rect.top - 8 - estimatedHeight
	let y = below
	if (below + estimatedHeight > maxBottom && above >= minTop) {
		y = above
	} else {
		y = Math.min(Math.max(minTop, below), Math.max(minTop, maxBottom - estimatedHeight))
	}
	return { x, y, visible: true }
}

type PendingSelection = Readonly<{
	postId: string
	quoteText: string
	prefix: string
	suffix: string
	x: number
	y: number
}>

/** `thread.view`: detects text selection inside `.post-body[data-post-id]`, renders highlights, and offers inline annotation creation. */
export function AnnotationLayer({ thread }: SlotProps['thread.view']) {
	const { t, i18n } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const queryClient = useQueryClient()
	const revalidator = useRevalidator()
	const [selection, setSelection] = useState<PendingSelection | null>(null)
	const [composing, setComposing] = useState(false)
	const [body, setBody] = useState('')
	const [submitting, setSubmitting] = useState(false)
	const [error, setError] = useState<string | undefined>(undefined)
	const [hasAnnotations, setHasAnnotations] = useState(false)
	const rangeRef = useRef<Range | null>(null)
	const anchorElRef = useRef<Element | null>(null)
	const composingRef = useRef(composing)
	const lastHighlightSigRef = useRef('')

	useEffect(() => {
		composingRef.current = composing
	}, [composing])

	const clearSelection = useCallback(() => {
		rangeRef.current = null
		anchorElRef.current = null
		setSelection(null)
		setComposing(false)
		setBody('')
		setError(undefined)
	}, [])

	useEffect(() => {
		const root = document.querySelector('[data-post-list]') ?? document.body
		const check = () =>
			setHasAnnotations(document.querySelector('[data-annotation-count]') !== null)
		check()
		const observer = new MutationObserver(check)
		observer.observe(root, { childList: true, subtree: true })
		return () => observer.disconnect()
	}, [])

	const listQuery = useQuery({
		queryKey: [EXT_ID, 'list', thread.id],
		enabled: hasAnnotations,
		queryFn: async ({ signal }) =>
			parseAnnotations(
				await getForumJson(`/ext/${EXT_ID}/list?threadId=${encodeURIComponent(thread.id)}`, signal),
			),
	})

	useEffect(() => {
		const api = getHighlightApi()
		const items = listQuery.data ?? []
		if (api === null || items.length === 0) {
			lastHighlightSigRef.current = ''
			api?.highlights.delete('forum-annotation')
			return undefined
		}
		let frame = 0
		const syncHighlights = () => {
			frame = 0
			const ranges: Range[] = []
			const sigParts: string[] = []
			const postElements = new Map<string, Element>()
			for (const el of document.querySelectorAll('.post-body[data-post-id]')) {
				const id = el.getAttribute('data-post-id')
				if (id) postElements.set(id, el)
			}
			for (const item of items) {
				const postEl = postElements.get(item.postId)
				if (!postEl) continue
				const range = findQuoteRange(postEl, item.quoteText, item.prefix, item.suffix)
				if (range !== null) {
					ranges.push(range)
					sigParts.push(`${item.id}:${range.startOffset}-${range.endOffset}`)
				}
			}
			const sig = sigParts.join('|')
			if (sig === lastHighlightSigRef.current) return
			lastHighlightSigRef.current = sig
			if (ranges.length === 0) {
				api.highlights.delete('forum-annotation')
			} else {
				api.highlights.set('forum-annotation', new api.HighlightCtor(...ranges))
			}
		}
		frame = requestAnimationFrame(syncHighlights)
		const root = document.querySelector('[data-post-list]') ?? document.body
		const observer = new MutationObserver(() => {
			if (frame === 0) frame = requestAnimationFrame(syncHighlights)
		})
		observer.observe(root, { childList: true, subtree: true })
		return () => {
			observer.disconnect()
			if (frame !== 0) cancelAnimationFrame(frame)
			lastHighlightSigRef.current = ''
			api.highlights.delete('forum-annotation')
		}
	}, [listQuery.data])

	useEffect(() => {
		if (viewer === null) return undefined
		let frame = 0
		const onPointerUp = (event: PointerEvent) => {
			const target = event.target
			if (target instanceof Element && target.closest('[data-annotation-popover]')) return
			if (frame !== 0) cancelAnimationFrame(frame)
			frame = requestAnimationFrame(() => {
				frame = 0
				const sel = window.getSelection()
				if (!sel || sel.isCollapsed) {
					if (!composingRef.current) clearSelection()
					return
				}
				const text = sel.toString().replaceAll(/\s+/gu, ' ').trim()
				if (text.length < 2 || text.length > QUOTE_MAX) {
					if (!composingRef.current) clearSelection()
					return
				}
				const anchorEl =
					sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement
				const focusEl =
					sel.focusNode instanceof Element ? sel.focusNode : sel.focusNode?.parentElement
				const postEl = anchorEl?.closest('[data-post-id]')
				const focusPostEl = focusEl?.closest('[data-post-id]')
				if (!postEl || postEl !== focusPostEl) {
					if (!composingRef.current) clearSelection()
					return
				}
				const postId = postEl.getAttribute('data-post-id')
				if (!postId) return
				const range = sel.getRangeAt(0).cloneRange()
				const pos = popoverPosition(range.getBoundingClientRect(), false, postEl)
				if (!pos.visible) return

				const fullText = (postEl.textContent ?? '').replaceAll(/\s+/gu, ' ')
				const idx = fullText.indexOf(text)
				const prefix = idx > 0 ? fullText.slice(Math.max(0, idx - 24), idx) : ''
				const suffix = idx >= 0 ? fullText.slice(idx + text.length, idx + text.length + 24) : ''

				rangeRef.current = range
				anchorElRef.current = postEl
				setSelection({
					postId,
					quoteText: text,
					prefix,
					suffix,
					x: pos.x,
					y: pos.y,
				})
				setComposing(false)
				setError(undefined)
			})
		}

		document.addEventListener('pointerup', onPointerUp)
		return () => {
			if (frame !== 0) cancelAnimationFrame(frame)
			document.removeEventListener('pointerup', onPointerUp)
		}
	}, [viewer, clearSelection])

	const hasSelection = selection !== null

	useEffect(() => {
		if (!hasSelection) return undefined
		let frame = 0
		const updatePos = () => {
			if (frame !== 0) return
			frame = requestAnimationFrame(() => {
				frame = 0
				const range = rangeRef.current
				if (!range || !document.contains(range.startContainer)) {
					clearSelection()
					return
				}
				const rect = range.getBoundingClientRect()
				const pos = popoverPosition(rect, composingRef.current, anchorElRef.current)
				if (!pos.visible) {
					if (!composingRef.current) {
						clearSelection()
						return
					}
					const { minTop, maxBottom, minLeft, maxRight } = popoverBounds(anchorElRef.current)
					const popoverWidth = Math.min(304, Math.max(220, maxRight - minLeft))
					const x = Math.min(
						Math.max(minLeft, rect.left),
						Math.max(minLeft, maxRight - popoverWidth),
					)
					const y = rect.bottom < minTop ? minTop : Math.max(minTop, maxBottom - 228)
					setSelection((cur) => (cur && (cur.x !== x || cur.y !== y) ? { ...cur, x, y } : cur))
					return
				}
				setSelection((cur) =>
					cur && (cur.x !== pos.x || cur.y !== pos.y) ? { ...cur, x: pos.x, y: pos.y } : cur,
				)
			})
		}
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target
			if (target instanceof Element && target.closest('[data-annotation-popover]')) return
			if (composingRef.current) clearSelection()
		}
		const onSelectionChange = () => {
			if (composingRef.current) return
			const sel = window.getSelection()
			if (!sel || sel.isCollapsed) clearSelection()
		}
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return
			if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return
			event.preventDefault()
			event.stopPropagation()
			clearSelection()
		}
		window.addEventListener('scroll', updatePos, { capture: true, passive: true })
		window.addEventListener('resize', updatePos, { passive: true })
		document.addEventListener('pointerdown', onPointerDown, true)
		document.addEventListener('selectionchange', onSelectionChange)
		document.addEventListener('keydown', onKeyDown, true)
		return () => {
			if (frame !== 0) cancelAnimationFrame(frame)
			window.removeEventListener('scroll', updatePos, true)
			window.removeEventListener('resize', updatePos)
			document.removeEventListener('pointerdown', onPointerDown, true)
			document.removeEventListener('selectionchange', onSelectionChange)
			document.removeEventListener('keydown', onKeyDown, true)
		}
	}, [hasSelection, clearSelection])

	if (viewer === null || selection === null) return null

	const submit = async (event: React.FormEvent) => {
		event.preventDefault()
		const trimmed = body.trim()
		if (trimmed === '' || submitting) return
		setSubmitting(true)
		setError(undefined)
		const res = await postExtJson(i18n, 'create', {
			postId: selection.postId,
			quoteText: selection.quoteText,
			prefix: selection.prefix,
			suffix: selection.suffix,
			body: trimmed,
		})
		setSubmitting(false)
		if (!res.ok) {
			setError(res.error)
			return
		}
		clearSelection()
		window.getSelection()?.removeAllRanges()
		await queryClient.invalidateQueries({ queryKey: [EXT_ID, 'list', thread.id] })
		void revalidator.revalidate()
	}

	const startComposing = () => {
		const range = rangeRef.current
		if (range !== null) {
			const pos = popoverPosition(range.getBoundingClientRect(), true, anchorElRef.current)
			if (pos.visible) {
				setSelection((cur) => (cur ? { ...cur, x: pos.x, y: pos.y } : null))
			}
		}
		setComposing(true)
	}

	const content = !composing ? (
		<div className="flex items-center justify-between gap-2">
			<Button tone="primary" size="sm" onPress={startComposing}>
				<MessageSquareQuote aria-hidden />
				<Trans>划词批注</Trans>
			</Button>
			<IconButton label={t`关闭`} size="sm" onPress={clearSelection}>
				<X aria-hidden />
			</IconButton>
		</div>
	) : (
		<KeyboardScope>
			<form onSubmit={submit} className="flex flex-col gap-2">
				<div className="flex items-center justify-between gap-2">
					<span className="text-ink-weak truncate text-meta">“{selection.quoteText}”</span>
					<IconButton label={t`关闭`} size="sm" onPress={clearSelection}>
						<X aria-hidden />
					</IconButton>
				</div>
				<FormError message={error} />
				<textarea
					aria-label={t`批注内容`}
					value={body}
					onChange={(e) => setBody(e.target.value)}
					maxLength={BODY_MAX}
					rows={2}
					required
					autoFocus
					placeholder={t`写下针对这段文字的批注…`}
					className="textarea w-full"
				/>
				<div className="flex justify-end gap-1.5">
					<Button tone="ghost" size="sm" onPress={clearSelection}>
						<Trans>取消</Trans>
					</Button>
					<Button type="submit" tone="primary" size="sm" isPending={submitting}>
						<Trans>发表</Trans>
					</Button>
				</div>
			</form>
		</KeyboardScope>
	)

	return (
		<div
			data-annotation-popover
			role={composing ? 'dialog' : 'region'}
			aria-label={t`划词批注`}
			style={{ left: selection.x, top: selection.y }}
			className="border-line bg-panel shadow-overlay animate-notice-in fixed z-50 w-[min(19rem,calc(100vw-1.5rem))] rounded-[2px] border p-2.5"
		>
			{content}
		</div>
	)
}

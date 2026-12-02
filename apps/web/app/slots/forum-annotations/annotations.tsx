import { MessageSquareQuote, Trash2, X } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button, IconButton } from '../../components/ui/button'
import { FormError, Timestamp } from '../../components/ui/display'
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
		if (record(data) && typeof data.message === 'string') return { ok: false, error: data.message }
	} catch {
		// Fall through to status text.
	}
	return { ok: false, error: `HTTP ${res.status}` }
}

/** `post.footer`: shows annotation count and expands inline highlight comments for this post. */
export function AnnotationFooter({ post }: SlotProps['post.footer']) {
	const { t } = useLingui()
	const context = useThreadContext()
	const queryClient = useQueryClient()
	const revalidator = useRevalidator()
	const [open, setOpen] = useState(false)
	const [busyId, setBusyId] = useState<string | null>(null)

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
		const res = await postExtJson('delete', { id })
		setBusyId(null)
		if (res.ok) {
			await queryClient.invalidateQueries({ queryKey: [EXT_ID, 'list', threadId] })
			void revalidator.revalidate()
		}
	}

	return (
		<div className="px-4 pb-3 lg:px-5">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				className="text-ink-weak hover:text-ink-strong inline-flex items-center gap-1.5 text-meta transition-colors"
			>
				<MessageSquareQuote aria-hidden size={13} />
				{t`${count} 条划词批注`}
			</button>
			{open && (
				<div className="border-line bg-control/40 mt-2 flex flex-col gap-2 rounded-[2px] border p-2.5">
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
								<blockquote className="border-accent/60 text-ink-weak border-l-2 pl-2 text-meta italic">
									{item.prefix !== '' ? `…${item.prefix}` : ''}
									<span className="text-ink-strong font-medium">{item.quoteText}</span>
									{item.suffix !== '' ? `${item.suffix}…` : ''}
								</blockquote>
								<div className="mt-1 flex items-start justify-between gap-2">
									<div className="min-w-0 flex-1 text-ui">
										<p className="text-ink break-words">{item.body}</p>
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
											<Trash2 aria-hidden size={13} />
										</IconButton>
									)}
								</div>
							</div>
						))
					)}
				</div>
			)}
		</div>
	)
}

type PendingSelection = Readonly<{
	postId: string
	quoteText: string
	prefix: string
	suffix: string
	x: number
	y: number
}>

/** `thread.view`: detects text selection inside `.post-body[data-post-id]` and offers inline annotation creation. */
export function AnnotationLayer({ thread }: SlotProps['thread.view']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const queryClient = useQueryClient()
	const revalidator = useRevalidator()
	const [selection, setSelection] = useState<PendingSelection | null>(null)
	const [composing, setComposing] = useState(false)
	const [body, setBody] = useState('')
	const [submitting, setSubmitting] = useState(false)
	const [error, setError] = useState<string | undefined>(undefined)

	useEffect(() => {
		if (viewer === null) return undefined
		const onMouseUp = (event: MouseEvent) => {
			const target = event.target
			if (target instanceof Element && target.closest('[data-annotation-popover]')) return
			const sel = window.getSelection()
			if (!sel || sel.isCollapsed) {
				if (!composing) setSelection(null)
				return
			}
			const text = sel.toString().replaceAll(/\s+/gu, ' ').trim()
			if (text.length < 2 || text.length > QUOTE_MAX) {
				setSelection(null)
				return
			}
			const anchorEl =
				sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement
			const focusEl =
				sel.focusNode instanceof Element ? sel.focusNode : sel.focusNode?.parentElement
			const postEl = anchorEl?.closest('[data-post-id]')
			const focusPostEl = focusEl?.closest('[data-post-id]')
			if (!postEl || postEl !== focusPostEl) {
				setSelection(null)
				return
			}
			const postId = postEl.getAttribute('data-post-id')
			if (!postId) return
			const range = sel.getRangeAt(0)
			const rect = range.getBoundingClientRect()
			if (rect.width === 0 && rect.height === 0) return

			const fullText = (postEl.textContent ?? '').replaceAll(/\s+/gu, ' ')
			const idx = fullText.indexOf(text)
			const prefix = idx > 0 ? fullText.slice(Math.max(0, idx - 24), idx) : ''
			const suffix = idx >= 0 ? fullText.slice(idx + text.length, idx + text.length + 24) : ''

			setSelection({
				postId,
				quoteText: text,
				prefix,
				suffix,
				x: Math.min(Math.max(12, rect.left), window.innerWidth - 320),
				y: Math.min(rect.bottom + 8, window.innerHeight - 180),
			})
			setComposing(false)
			setError(undefined)
		}

		document.addEventListener('mouseup', onMouseUp)
		return () => document.removeEventListener('mouseup', onMouseUp)
	}, [viewer, composing])

	if (viewer === null || selection === null) return null

	const submit = async (event: React.FormEvent) => {
		event.preventDefault()
		const trimmed = body.trim()
		if (trimmed === '' || submitting) return
		setSubmitting(true)
		setError(undefined)
		const res = await postExtJson('create', {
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
		setBody('')
		setSelection(null)
		setComposing(false)
		window.getSelection()?.removeAllRanges()
		await queryClient.invalidateQueries({ queryKey: [EXT_ID, 'list', thread.id] })
		void revalidator.revalidate()
	}

	return (
		<div
			data-annotation-popover
			style={{ left: selection.x, top: selection.y }}
			className="border-line bg-panel fixed z-50 w-76 rounded-[2px] border p-2.5 shadow-lg"
		>
			{!composing ? (
				<div className="flex items-center justify-between gap-2">
					<Button tone="primary" size="sm" onPress={() => setComposing(true)}>
						<MessageSquareQuote aria-hidden size={14} />
						<Trans>划词批注</Trans>
					</Button>
					<IconButton label={t`关闭`} size="sm" onPress={() => setSelection(null)}>
						<X aria-hidden size={14} />
					</IconButton>
				</div>
			) : (
				<form onSubmit={submit} className="flex flex-col gap-2">
					<div className="flex items-center justify-between gap-2">
						<span className="text-ink-weak truncate text-meta">“{selection.quoteText}”</span>
						<IconButton
							label={t`关闭`}
							size="sm"
							onPress={() => {
								setSelection(null)
								setComposing(false)
							}}
						>
							<X aria-hidden size={14} />
						</IconButton>
					</div>
					<FormError message={error} />
					<textarea
						value={body}
						onChange={(e) => setBody(e.target.value)}
						maxLength={BODY_MAX}
						rows={2}
						required
						autoFocus
						placeholder={t`写下针对这段文字的批注…`}
						className="border-line bg-page text-ink-strong w-full rounded-[2px] border p-2 text-ui outline-none focus:border-accent"
					/>
					<div className="flex justify-end gap-1.5">
						<Button
							tone="ghost"
							size="sm"
							onPress={() => {
								setComposing(false)
								setSelection(null)
							}}
						>
							<Trans>取消</Trans>
						</Button>
						<Button type="submit" tone="primary" size="sm" isPending={submitting}>
							<Trans>发表</Trans>
						</Button>
					</div>
				</form>
			)}
		</div>
	)
}

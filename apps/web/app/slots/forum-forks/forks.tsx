import type { PostDto, ThreadDto } from '@pluxum/domain'
import { Modal } from '@heroui/react'
import { t as tm } from '@lingui/core/macro'
import { GitFork } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { StageLink, useStageNavigate } from '../../components/stage/stage'
import { Button } from '../../components/ui/button'
import { FormError, MetaItem, MetaList } from '../../components/ui/display'
import { NativeSelect } from '../../components/ui/field'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { ConfirmDialog } from '../../components/ui/overlay'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { loader as forumStageLoader } from '../../routes/forum-stage'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-forks'

type ForkLink = Readonly<{
	threadId: string
	threadRef: string
	title: string
	categorySlug: string
}>

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function parseLink(value: unknown): ForkLink | null {
	if (
		!record(value) ||
		typeof value.threadId !== 'string' ||
		typeof value.threadRef !== 'string' ||
		typeof value.title !== 'string' ||
		typeof value.categorySlug !== 'string'
	) {
		return null
	}
	return {
		threadId: value.threadId,
		threadRef: value.threadRef,
		title: value.title,
		categorySlug: value.categorySlug,
	}
}

function forkedFromOf(thread: ThreadDto): (ForkLink & Readonly<{ postNumber: number }>) | null {
	const value = thread.ext[EXT_ID]
	if (!record(value) || !('forkedFrom' in value)) return null
	const raw = value.forkedFrom
	const link = parseLink(raw)
	if (link === null || !record(raw) || typeof raw.postNumber !== 'number') return null
	return { ...link, postNumber: raw.postNumber }
}

function forkedToOf(post: PostDto): ForkLink[] {
	const value = post.ext[EXT_ID]
	if (!record(value) || !Array.isArray(value.forkedTo)) return []
	return value.forkedTo.flatMap((item: unknown) => {
		const link = parseLink(item)
		return link === null ? [] : [link]
	})
}

/** `post.actions`: adds "分叉为新主题" in a post's menu and submits to `ext/forum-forks/create`. */
export function ForkAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t, i18n } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const boards = useRouteLoaderData<typeof forumStageLoader>('routes/forum-stage')?.categories ?? []
	const context = useThreadContext()
	const navigate = useStageNavigate()
	const writableBoards = boards.filter((b) => b.kind === 'board' && b.can.createThread)
	const [open, setOpen] = useState(false)
	const [categoryId, setCategoryId] = useState('')
	const [title, setTitle] = useState('')
	const [body, setBody] = useState('')
	const [includeQuote, setIncludeQuote] = useState(true)
	const [submitting, setSubmitting] = useState(false)
	const [confirmDiscard, setConfirmDiscard] = useState(false)
	const [error, setError] = useState<string | undefined>(undefined)

	const tryClose = () => {
		if (submitting) return
		if (title.trim() !== '' || body.trim() !== '') {
			setConfirmDiscard(true)
			return
		}
		setOpen(false)
	}

	const available =
		context !== null && !post.deleted && viewer !== null && writableBoards.length > 0
	const defaultBoardId =
		writableBoards.find((b) => b.id === context?.thread.categoryId)?.id ??
		writableBoards[0]?.id ??
		''

	useEffect(() => {
		setMenuItems(
			available
				? [
						{
							id: 'fork',
							label: t`分叉为新主题`,
							onAction: () => {
								setCategoryId('')
								setTitle('')
								setBody('')
								setIncludeQuote(true)
								setError(undefined)
								setOpen(true)
							},
						},
					]
				: [],
		)
	}, [available, setMenuItems, t])

	if (!available) return null

	const submit = async (event: React.FormEvent) => {
		event.preventDefault()
		if (title.trim() === '' || submitting) return
		setSubmitting(true)
		setError(undefined)
		try {
			const res = await fetch(`/api/forum/ext/${EXT_ID}/create`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({
					postId: post.id,
					categoryId: categoryId || defaultBoardId,
					title: title.trim(),
					body: body.trim(),
					includeQuote,
				}),
			})
			const json: unknown = await res.json().catch(() => null)
			if (!res.ok) {
				setError(apiErrorTextOfBody(i18n, json) ?? tm(i18n)`操作失败，请重试`)
				setSubmitting(false)
				return
			}
			setOpen(false)
			setSubmitting(false)
			if (
				record(json) &&
				typeof json.categorySlug === 'string' &&
				typeof json.threadRef === 'string'
			) {
				void navigate(`/c/${json.categorySlug}/t/${json.threadRef}`)
			}
		} catch {
			setError(t`网络请求失败`)
			setSubmitting(false)
		}
	}

	return (
		<>
			<Modal
				isOpen={open}
				onOpenChange={(next) => {
					if (!next) tryClose()
				}}
			>
				<Modal.Backdrop isKeyboardDismissDisabled={false}>
					<Modal.Container size="md">
						<Modal.Dialog>
							<KeyboardScope>
								<form onSubmit={submit} className="flex flex-col gap-3">
									<Modal.Header>
										<Modal.Heading className="text-ink-strong text-heading font-bold">
											<Trans>从 #{post.number} 楼分叉出新主题</Trans>
										</Modal.Heading>
									</Modal.Header>
									<Modal.Body className="flex flex-col gap-3">
										<FormError message={error} />
										<label className="flex flex-col gap-1">
											<span className="label">
												<Trans>目标版块</Trans>
											</span>
											<NativeSelect
												value={categoryId || defaultBoardId}
												onChange={(e) => setCategoryId(e.target.value)}
											>
												{writableBoards.map((board) => (
													<option key={board.id} value={board.id}>
														{board.name}
													</option>
												))}
											</NativeSelect>
										</label>
										<label className="flex flex-col gap-1">
											<span className="label">
												<Trans>新主题标题</Trans>
											</span>
											<input
												type="text"
												required
												maxLength={200}
												value={title}
												onChange={(e) => setTitle(e.target.value)}
												placeholder={t`为分支讨论起个标题`}
												autoFocus
												className="input w-full"
											/>
										</label>
										<label className="flex flex-col gap-1">
											<span className="label">
												<Trans>补充说明（可选）</Trans>
											</span>
											<textarea
												rows={3}
												maxLength={10000}
												value={body}
												onChange={(e) => setBody(e.target.value)}
												placeholder={t`说明为什么从该楼延伸讨论…`}
												className="textarea w-full"
											/>
										</label>
										<label className="text-ink flex cursor-pointer items-center gap-2 text-ui">
											<input
												type="checkbox"
												className="accent-accent size-4"
												checked={includeQuote}
												onChange={(e) => setIncludeQuote(e.target.checked)}
											/>
											<Trans>自动引用原楼层摘要</Trans>
										</label>
									</Modal.Body>
									<Modal.Footer className="flex justify-end gap-2">
										<Button tone="ghost" onPress={tryClose}>
											<Trans>取消</Trans>
										</Button>
										<Button type="submit" tone="primary" isPending={submitting}>
											<Trans>创建分叉主题</Trans>
										</Button>
									</Modal.Footer>
								</form>
							</KeyboardScope>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
			<ConfirmDialog
				isOpen={confirmDiscard}
				onOpenChange={setConfirmDiscard}
				title={t`放弃创建分叉主题？`}
				confirmLabel={t`放弃`}
				onConfirm={() => setOpen(false)}
			/>
		</>
	)
}

/** `post.before`: above post #1, indicates the source post when this thread was forked. */
export function ForkedFromBanner({ post, thread }: SlotProps['post.before']) {
	if (post.number !== 1) return null
	const source = forkedFromOf(thread)
	if (source === null) return null
	return (
		<li className="px-4 pt-4 lg:px-0">
			<div className="border-accent bg-panel text-ink-weak flex items-center gap-2 border-l-2 px-4 py-2.5 text-meta rounded-[2px]">
				<GitFork aria-hidden size={14} className="text-accent shrink-0" />
				<span>
					<Trans>
						分叉自{' '}
						<StageLink
							to={`/c/${source.categorySlug}/t/${source.threadRef}?floor=${source.postNumber}`}
							className="text-ink-strong font-bold hover:underline"
						>
							{source.title} #{source.postNumber}
						</StageLink>
					</Trans>
				</span>
			</div>
		</li>
	)
}

/** `post.footer`: lists threads forked from this floor. */
export function ForkedToFooter({ post }: SlotProps['post.footer']) {
	const links = forkedToOf(post)
	if (links.length === 0) return null
	return (
		<div className="px-4 pb-3 lg:px-5">
			<div className="text-ink-weak flex flex-wrap items-center gap-x-2 gap-y-1 text-meta">
				<span className="inline-flex items-center gap-1">
					<GitFork aria-hidden size={12} />
					<Trans>分叉主题：</Trans>
				</span>
				<MetaList className="flex-wrap gap-y-1">
					{links.map((link) => (
						<MetaItem key={link.threadId} className="min-w-0 break-words">
							<StageLink
								to={`/c/${link.categorySlug}/t/${link.threadRef}`}
								className="text-accent hover:underline"
							>
								{link.title}
							</StageLink>
						</MetaItem>
					))}
				</MetaList>
			</div>
		</div>
	)
}

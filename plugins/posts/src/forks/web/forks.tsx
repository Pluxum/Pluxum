import { isRecord, type PostDto, type ThreadDto } from '@pluxum/domain'
import { GitFork } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'

import {
	Button,
	FormError,
	MetaItem,
	MetaList,
	NativeSelect,
	ConfirmDialog,
	DialogModal,
	type MenuItem,
	postExtJson,
	StageLink,
	useStageNavigate,
} from '@pluxum/ui'
import { useForksBoards, useThread, useViewer } from '@pluxum/sdk/web'

/** What the slots hand their components. */
type PostActionsProps = Readonly<{
	post: PostDto
	setMenuItems: (items: readonly MenuItem[]) => void
}>
type PostBeforeProps = Readonly<{ post: PostDto; thread: ThreadDto }>
type PostFooterProps = Readonly<{ post: PostDto }>

const EXT_ID = 'forum-forks'

type ForkLink = Readonly<{
	threadId: string
	threadRef: string
	title: string
	categorySlug: string
}>

function parseLink(value: unknown): ForkLink | null {
	if (
		!isRecord(value) ||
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
	if (!isRecord(value) || !('forkedFrom' in value)) return null
	const raw = value.forkedFrom
	const link = parseLink(raw)
	if (link === null || !isRecord(raw) || typeof raw.postNumber !== 'number') return null
	return { ...link, postNumber: raw.postNumber }
}

function forkedToOf(post: PostDto): ForkLink[] {
	const value = post.ext[EXT_ID]
	if (!isRecord(value) || !Array.isArray(value.forkedTo)) return []
	return value.forkedTo.flatMap((item: unknown) => {
		const link = parseLink(item)
		return link === null ? [] : [link]
	})
}

/** `post.actions`: adds "分叉为新主题" in a post's menu and submits to `ext/forum-forks/create`. */
export function ForkAction({ post, setMenuItems }: PostActionsProps) {
	const { t, i18n } = useLingui()
	const viewer = useViewer()?.user ?? null
	const boards = useForksBoards()
	const context = useThread()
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
		if (submitting) return
		if (title.trim() === '') {
			setError(t`请输入有效的主题标题`)
			return
		}
		setSubmitting(true)
		setError(undefined)
		try {
			const json = await postExtJson(
				EXT_ID,
				'create',
				{
					postId: post.id,
					categoryId: categoryId || defaultBoardId,
					title: title.trim(),
					body: body.trim(),
					includeQuote,
				},
				{ i18n },
			)
			if (
				isRecord(json) &&
				typeof json.categorySlug === 'string' &&
				typeof json.threadRef === 'string'
			) {
				setOpen(false)
				setSubmitting(false)
				void navigate(`/c/${json.categorySlug}/t/${json.threadRef}`)
				return
			}
			setError(t`操作失败，请重试`)
			setSubmitting(false)
		} catch (caught) {
			setError(caught instanceof Error && caught.message !== '' ? caught.message : t`网络请求失败`)
			setSubmitting(false)
		}
	}

	return (
		<>
			<DialogModal
				isOpen={open}
				onOpenChange={(next) => {
					if (!next && !submitting) tryClose()
				}}
				size="md"
				title={<Trans>从 #{post.number} 楼分叉出新主题</Trans>}
				onSubmit={submit}
				footer={
					<>
						<Button tone="ghost" isDisabled={submitting} onPress={tryClose}>
							<Trans>取消</Trans>
						</Button>
						<Button type="submit" tone="primary" isPending={submitting}>
							<Trans>创建分叉主题</Trans>
						</Button>
					</>
				}
			>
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
			</DialogModal>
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
export function ForkedFromBanner({ post, thread }: PostBeforeProps) {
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
export function ForkedToFooter({ post }: PostFooterProps) {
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

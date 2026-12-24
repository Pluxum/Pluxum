import type { PageDto, PostDto } from '@pluxum/domain'
import type { ReplaceableComponentProps } from '@pluxum/sdk/web'
import { ChevronDown, ChevronUp, MessageSquareReply, Pencil, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Form, Link, useActionData, useFetcher, useNavigation, useRevalidator } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { useActiveEditor } from '../../lib/active-editors'
import { isAnonymousUser } from '../../lib/anonymous'
import { storeDraft } from '../../lib/drafts'
import { Replaceable } from '../../lib/replaceable'
import { withoutLeadingTitle } from '../../lib/post-html'
import { PostFooterSlots, PostReactionSlots, usePostMenuSlots } from '../../slots/slots'
import { Composer } from '../composer/composer'
import {
	Button,
	FormError,
	MetaItem,
	MetaList,
	Tag,
	Timestamp,
	imagesForClick,
	useLightbox,
	ActionMenu,
	ConfirmDialog,
	type MenuItem,
} from '@pluxum/ui'
import { EditedMark } from './post-history'
import { UserAvatar } from './user-avatar'

/**
 * Copies the link that finds a post wherever it is shown, folded floors and later pages included.
 * False when there is no clipboard (plain HTTP) or no permission.
 */
async function copyPostLink(post: PostDto): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(
			`${window.location.origin}/t/${post.threadId}/${post.number}`,
		)
		return true
	} catch {
		return false
	}
}

/**
 * One post of a thread. Editing happens in place; deleting asks first. Both post to the thread
 * route's action with an `intent`.
 */
export function PostCard({
	post,
	number,
	byThreadAuthor,
	opening,
	threadTitle,
	bodyMax,
	threadAuthorId,
	canReply = false,
	continued = false,
}: {
	post: PostDto
	/** Position in the thread, 1 for the opening post. */
	number: number
	byThreadAuthor: boolean
	/** The opening post goes away only with its thread, so it has no delete of its own. */
	opening: boolean
	/** The thread's title: an opening post that starts by repeating it drops that line. */
	threadTitle: string
	bodyMax: number | undefined
	/** Marks replies inside the floor by the thread's author. */
	threadAuthorId?: string
	/** Whether the viewer may answer inside this floor. */
	canReply?: boolean
	/** Follows a floor by the same author moments earlier: shares its head, no avatar or name. */
	continued?: boolean
}) {
	const { t } = useLingui()
	// Who the floor's reply box answers (only closed explicitly on cancel or own reply completion).
	const [answering, setAnswering] = useState<PostDto | null>(null)
	const answerTo = (target: PostDto) => setAnswering(target)
	const nested = post.replies !== undefined && !opening
	const [editing, setEditing] = useState(false)
	const [confirming, setConfirming] = useState(false)
	const lightbox = useLightbox()
	const [copied, setCopied] = useState(false)
	const ext = usePostMenuSlots(post)
	// Order: share, then what extensions add (report), then the author's own edit and delete.
	const items: MenuItem[] = [
		{
			id: 'copy-link',
			label: t`复制本楼链接`,
			onAction: async () => {
				if (!(await copyPostLink(post))) return
				setCopied(true)
				window.setTimeout(() => setCopied(false), 2000)
			},
		},
		...ext.items,
	]
	if (!post.deleted && post.can.edit) {
		items.push({ id: 'edit', label: t`编辑`, icon: Pencil, onAction: () => setEditing(true) })
	}
	if (!post.deleted && post.can.delete && !opening) {
		items.push({
			id: 'delete',
			label: t`删除`,
			icon: Trash2,
			danger: true,
			onAction: () => setConfirming(true),
		})
	}
	const anonymous = isAnonymousUser(post.author)
	// The end of the head, the same on every floor: reactions, number, reply, menu.
	const actions = (
		<div className="post-head-end flex shrink-0 items-center gap-x-0.5">
			{!post.deleted && !editing && <PostReactionSlots post={post} />}
			<a
				href={`#post-${post.number}`}
				data-floor-number
				className="text-ink-faint hover:text-ink-strong px-1.5 text-meta tabular-nums"
				aria-label={t`第 ${number} 楼的链接`}
			>
				#{number}
			</a>
			<div className="post-head-tools flex items-center">
				{nested && canReply && !post.deleted && (
					<Button
						tone="ghost"
						size="sm"
						className="text-ink-weak max-sm:button--icon-only"
						aria-label={t`回复第 ${number} 楼`}
						onPress={() => answerTo(post)}
					>
						<MessageSquareReply aria-hidden />
						<span className="max-sm:sr-only">
							<Trans context="verb">回复</Trans>
						</span>
					</Button>
				)}
				<ActionMenu label={t`第 ${number} 楼的操作`} items={items} />
				{ext.slots}
			</div>
		</div>
	)
	return (
		<li
			id={`post-${post.number}`}
			// What the thread's floor timeline reads off the page.
			data-floor={number}
			data-floor-author={post.author.displayName}
			data-floor-time={post.createdAt}
			data-floor-deleted={post.deleted ? '1' : undefined}
			// A list divided by lines; a run of floors by one author shares the first one's head.
			className={`group relative flex scroll-mt-20 gap-4 px-4 lg:px-0 ${
				continued
					? 'pt-1 pb-4'
					: opening
						? 'border-line-soft border-t pt-5 pb-7'
						: 'border-line-soft border-t pt-4 pb-5'
			}${!opening && !editing ? ' post-card-cv' : ''}`}
			// Images in the body and the attachment strip open in the viewer, all of this post's in turn.
			onClick={(event) => {
				const found = lightbox ? imagesForClick(event, event.currentTarget) : null
				if (lightbox && found) {
					event.preventDefault()
					lightbox(found.images, found.index)
				}
			}}
		>
			{/* A column of its own; on phones the picture moves up beside the name and the text gets the
			    whole width (`post-avatar`). */}
			<div
				className={`post-avatar flex w-9 shrink-0 justify-center ${continued ? 'max-md:hidden' : ''}`}
			>
				{continued ? null : anonymous ? (
					<span aria-hidden>
						<UserAvatar user={post.author} size="lg" />
					</span>
				) : (
					<Link to={`/u/${post.author.handle}`} viewTransition tabIndex={-1} aria-hidden>
						<UserAvatar user={post.author} size="lg" />
					</Link>
				)}
			</div>
			<div className="min-w-0 flex-1">
				{continued ? (
					// Beside the first lines, which wrap around it: it shares no row with a name here.
					<div className="post-head-float float-right ml-3 flex items-center">
						{copied && (
							<span role="status" className="text-ink-weak text-meta">
								{t`已复制链接`}
							</span>
						)}
						{actions}
					</div>
				) : (
					<div className="post-head">
						<PostHeader
							post={post}
							number={number}
							byThreadAuthor={byThreadAuthor}
							copied={copied}
							actions={actions}
						/>
					</div>
				)}
				{post.deleted ? (
					<p className="text-ink-weak pt-1 italic">
						<Trans>该回复已删除</Trans>
					</p>
				) : editing ? (
					<EditPost post={post} bodyMax={bodyMax} onDone={() => setEditing(false)} />
				) : (
					// The forum core has already filtered this HTML against its allowlist.
					<PostBody
						post={post}
						html={opening ? withoutLeadingTitle(post.bodyHtml, threadTitle) : post.bodyHtml}
						variant={continued ? 'continued' : 'floor'}
					/>
				)}
				{!post.deleted && !editing && (
					// Footer extensions pad themselves for the old card; the column already lines them up.
					<div className="mt-3 flex flex-col gap-2 empty:hidden [&>*]:px-0! [&>*]:pb-0!">
						<PostFooterSlots post={post} />
					</div>
				)}
				{nested && post.replies !== undefined && (
					<FloorReplies
						floor={post}
						replies={post.replies}
						threadAuthorId={threadAuthorId}
						canReply={canReply}
						bodyMax={bodyMax}
						answer={answering}
						onAnswer={answerTo}
						onCancelAnswer={() => setAnswering(null)}
					/>
				)}
			</div>
			<ConfirmDialog
				isOpen={confirming}
				onOpenChange={setConfirming}
				title={t`删除这条回复？`}
				confirmLabel={t`删除`}
				fields={{ intent: 'delete-post', postId: post.id }}
			/>
		</li>
	)
}

/** The head of a top-level floor: author, time and the actions the card hands over. */
function BuiltInPostHeader({
	post,
	byThreadAuthor,
	copied,
	actions,
}: ReplaceableComponentProps['PostHeader']) {
	const { t } = useLingui()
	const anonymous = isAnonymousUser(post.author)
	return (
		<div className="flex min-h-7 min-w-0 items-center gap-2">
			<div className="text-ink-weak flex min-w-0 flex-1 items-center gap-x-3 text-meta">
				<MetaList className="flex-wrap">
					<li className="flex min-w-0 items-center gap-x-1.5">
						{anonymous ? (
							<span className="text-ink-strong truncate text-body font-bold">
								{post.author.displayName}
							</span>
						) : (
							<Link
								to={`/u/${post.author.handle}`}
								viewTransition
								className="text-ink-strong truncate text-body font-bold hover:underline"
							>
								{post.author.displayName}
							</Link>
						)}
						{byThreadAuthor && !(anonymous && post.author.handle === 'anon-0') && (
							<Tag>
								<Trans>楼主</Trans>
							</Tag>
						)}
					</li>
					<MetaItem tone="tertiary">
						<Timestamp iso={post.createdAt} />
					</MetaItem>
					{post.editedAt !== null && !post.deleted && (
						<MetaItem tone="tertiary">
							<EditedMark post={post} />
						</MetaItem>
					)}
				</MetaList>
				{copied && <span role="status">{t`已复制链接`}</span>}
			</div>
			{actions}
		</div>
	)
}

/** An extension may replace it (`PostHeader`). */
const PostHeader = Replaceable('PostHeader', BuiltInPostHeader)

const POST_BODY_SPACING = { floor: ' pt-2', continued: '', reply: ' mt-0.5' } as const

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

/** How many replies of a floor one request fetches when the visitor asks for the rest. */
const REPLY_PAGE = 50

/** A page of replies as the API answers it (the API checks the shape of every post). */
function isReplyPage(value: unknown): value is PageDto<PostDto> {
	return (
		typeof value === 'object' &&
		value !== null &&
		'items' in value &&
		Array.isArray(value.items) &&
		'total' in value &&
		typeof value.total === 'number'
	)
}

/**
 * The replies inside a floor ("楼中楼"), one level deep: the first few come with the page and
 * "展开" fetches the rest. Each can be answered (the answer stays in this floor and names who it
 * answers), edited or deleted like a post; the box for answering sits at the end of the block.
 */
function FloorReplies({
	floor,
	replies,
	threadAuthorId,
	canReply,
	bodyMax,
	answer,
	onAnswer,
	onCancelAnswer,
}: {
	floor: PostDto
	replies: Readonly<{ items: PostDto[]; total: number }>
	threadAuthorId: string | undefined
	canReply: boolean
	bodyMax: number | undefined
	answer: PostDto | null
	onAnswer: (target: PostDto) => void
	onCancelAnswer: () => void
}) {
	const { t } = useLingui()
	// The whole list once fetched; null shows the replies the page came with.
	const [fetched, setFetched] = useState<PostDto[] | null>(null)
	const [loading, setLoading] = useState(false)
	const [failed, setFailed] = useState(false)
	const shown = fetched ?? replies.items
	const hidden = replies.total - shown.length

	const loadAllReplies = async (signal?: AbortSignal): Promise<PostDto[]> => {
		const all: PostDto[] = []
		for (let page = 1; ; page++) {
			// oxlint-disable-next-line no-await-in-loop -- pages come in order, rarely more than one.
			const response = await fetch(
				`/api/forum/posts/${encodeURIComponent(floor.id)}/replies?page=${page}&pageSize=${REPLY_PAGE}`,
				{ headers: { accept: 'application/json' }, signal },
			)
			if (!response.ok) throw new Error(`replies: ${response.status}`)
			// oxlint-disable-next-line no-await-in-loop -- see above.
			const body: unknown = await response.json()
			if (!isReplyPage(body)) throw new Error('replies: unexpected answer')
			all.push(...body.items)
			if (all.length >= body.total || body.items.length === 0) break
		}
		return all
	}

	const fetchAll = async (signal?: AbortSignal) => {
		setLoading(true)
		setFailed(false)
		try {
			setFetched(await loadAllReplies(signal))
		} catch {
			if (!signal?.aborted) setFailed(true)
		} finally {
			if (!signal?.aborted) setLoading(false)
		}
	}

	// The page reloaded (a reply was posted, edited or deleted): an unfolded list follows it.
	const expanded = fetched !== null
	/* oxlint-disable react/exhaustive-effect-dependencies -- refetch only when the page's replies change. */
	useEffect(() => {
		if (!expanded) return undefined
		const controller = new AbortController()
		void (async () => {
			try {
				const all = await loadAllReplies(controller.signal)
				if (!controller.signal.aborted) {
					setFetched(all)
					setFailed(false)
				}
			} catch {
				if (!controller.signal.aborted) setFailed(true)
			}
		})()
		return () => controller.abort()
		// oxlint-disable-next-line react-hooks/exhaustive-deps -- refetch only when the page's replies change.
	}, [replies])
	/* oxlint-enable react/exhaustive-effect-dependencies */

	if (shown.length === 0 && answer === null) return null
	return (
		<div className="floor-replies bg-control/60 mt-2 rounded-[2px] px-3 py-1">
			{shown.length > 0 && (
				<ul className="divide-line-soft divide-y">
					{shown.map((reply) => (
						<FloorReply
							key={reply.id}
							reply={reply}
							byThreadAuthor={reply.author.id === threadAuthorId}
							canReply={canReply}
							bodyMax={bodyMax}
							onAnswer={() => onAnswer(reply)}
						/>
					))}
				</ul>
			)}
			{(hidden > 0 || expanded) && (
				<div className="flex items-center gap-3 py-2 text-meta">
					{hidden > 0 ? (
						<button
							type="button"
							className="text-accent inline-flex cursor-pointer items-center gap-1 hover:underline disabled:opacity-60"
							disabled={loading}
							onClick={() => void fetchAll()}
						>
							<ChevronDown aria-hidden size={14} />
							{loading ? t`加载中…` : t`展开剩余 ${hidden} 条回复`}
						</button>
					) : (
						<button
							type="button"
							className="text-ink-weak hover:text-ink-strong inline-flex cursor-pointer items-center gap-1"
							onClick={() => setFetched(null)}
						>
							<ChevronUp aria-hidden size={14} />
							<Trans>收起</Trans>
						</button>
					)}
					{failed && (
						<span className="text-danger">
							<Trans>加载失败，请重试。</Trans>
						</span>
					)}
				</div>
			)}
			{answer !== null && (
				<AnswerInFloor
					target={answer}
					draftKey={`reply:${floor.threadId}:${floor.id}`}
					bodyMax={bodyMax}
					key={floor.id}
					onCancel={onCancelAnswer}
				/>
			)}
		</div>
	)
}

/** One reply inside a floor: compact, with who it answers before its text. */
function FloorReply({
	reply,
	byThreadAuthor,
	canReply,
	bodyMax,
	onAnswer,
}: {
	reply: PostDto
	byThreadAuthor: boolean
	canReply: boolean
	bodyMax: number | undefined
	onAnswer: () => void
}) {
	const { t } = useLingui()
	const [editing, setEditing] = useState(false)
	const [confirming, setConfirming] = useState(false)
	const [copied, setCopied] = useState(false)
	const ext = usePostMenuSlots(reply)
	const replyNumber = reply.number
	const items: MenuItem[] = [
		{
			id: 'copy-link',
			label: t`复制链接`,
			onAction: async () => {
				if (!(await copyPostLink(reply))) return
				setCopied(true)
				window.setTimeout(() => setCopied(false), 2000)
			},
		},
		...ext.items,
	]
	if (reply.can.edit) {
		items.push({
			id: 'edit',
			label: t`编辑`,
			icon: Pencil,
			onAction: () => setEditing(true),
		})
	}
	if (reply.can.delete) {
		items.push({
			id: 'delete',
			label: t`删除`,
			icon: Trash2,
			danger: true,
			onAction: () => setConfirming(true),
		})
	}
	return (
		// No `data-floor`: the floor timeline lists top-level floors only.
		<li id={`post-${reply.number}`} className="group scroll-mt-24 py-2">
			<div className="flex items-start gap-2">
				{isAnonymousUser(reply.author) ? (
					<span aria-hidden>
						<UserAvatar user={reply.author} size="sm" />
					</span>
				) : (
					<Link to={`/u/${reply.author.handle}`} viewTransition tabIndex={-1} aria-hidden>
						<UserAvatar user={reply.author} size="sm" />
					</Link>
				)}
				<div className="min-w-0 flex-1">
					<p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-meta">
						{isAnonymousUser(reply.author) ? (
							<span className="text-ink-strong font-bold">{reply.author.displayName}</span>
						) : (
							<Link
								to={`/u/${reply.author.handle}`}
								viewTransition
								className="text-ink-strong font-bold hover:underline"
							>
								{reply.author.displayName}
							</Link>
						)}
						{byThreadAuthor &&
							!(isAnonymousUser(reply.author) && reply.author.handle === 'anon-0') && (
								<Tag>
									<Trans>楼主</Trans>
								</Tag>
							)}
						{reply.replyTo !== null && (
							<>
								<span className="text-ink-weak">
									<Trans context="replying to a user">回复</Trans>
								</span>
								{isAnonymousUser(reply.replyTo) ? (
									<span className="text-ink-strong">{reply.replyTo.displayName}</span>
								) : (
									<Link
										to={`/u/${reply.replyTo.handle}`}
										viewTransition
										className="text-ink-strong hover:underline"
									>
										{reply.replyTo.displayName}
									</Link>
								)}
							</>
						)}
					</p>
					{editing ? (
						<div className="max-sm:-mr-1 max-sm:-ml-9">
							<EditPost post={reply} bodyMax={bodyMax} onDone={() => setEditing(false)} compact />
						</div>
					) : (
						<PostBody post={reply} html={reply.bodyHtml} variant="reply" />
					)}
					<div className="text-ink-weak mt-0.5 flex items-center gap-2 text-meta">
						<Timestamp iso={reply.createdAt} />
						<EditedMark post={reply} />
						<a href={`#post-${reply.number}`} className="hover:text-ink-strong tabular-nums">
							#{reply.number}
						</a>
						{canReply && (
							<button
								type="button"
								className="hover:text-ink-strong cursor-pointer"
								onClick={onAnswer}
							>
								<Trans context="verb">回复</Trans>
							</button>
						)}
					</div>
				</div>
				{copied && <span role="status" className="text-ink-weak text-micro">{t`已复制链接`}</span>}
				<ActionMenu label={t`第 ${replyNumber} 楼的操作`} items={items} />
				{ext.slots}
			</div>
			<ConfirmDialog
				isOpen={confirming}
				onOpenChange={setConfirming}
				title={t`删除这条回复？`}
				confirmLabel={t`删除`}
				fields={{ intent: 'delete-post', postId: reply.id }}
			/>
		</li>
	)
}

/** The box at the end of a floor's replies that answers the floor or one reply in it. */
function AnswerInFloor({
	target,
	draftKey,
	bodyMax,
	onCancel,
}: {
	target: PostDto
	/** The floor's draft: answers to the floor and to replies in it share it. */
	draftKey: string
	bodyMax: number | undefined
	onCancel: () => void
}) {
	const { t } = useLingui()
	useActiveEditor(true)
	const targetName = target.author.displayName
	const navigation = useNavigation()
	const submitting =
		navigation.state === 'submitting' && navigation.formData?.get('parentId') === target.id
	const result = useActionData<{ error?: string; intent?: string; parentId?: string }>()
	const error =
		result?.intent === 'reply' && result.parentId === target.id ? result.error : undefined
	const [wasSubmitting, setWasSubmitting] = useState(false)
	const [bodyText, setBodyText] = useState('')
	const [confirmDiscard, setConfirmDiscard] = useState(false)

	if (submitting && !wasSubmitting) {
		setWasSubmitting(true)
	} else if (navigation.state === 'idle' && wasSubmitting) {
		setWasSubmitting(false)
		if (error === undefined) onCancel()
	}

	const tryCancel = () => {
		if (bodyText.trim() !== '') {
			setConfirmDiscard(true)
			return
		}
		onCancel()
	}

	return (
		<>
			<Form method="post" className="animate-unfold">
				<div className="flex flex-col gap-2 py-2">
					<input type="hidden" name="intent" value="reply" />
					<input type="hidden" name="parentId" value={target.id} />
					<FormError message={error} />
					<Composer
						label={t`回复 ${targetName}`}
						hideLabel
						required
						maxLength={bodyMax}
						rows={2}
						placeholder={t`回复 ${targetName}`}
						autoFocus
						deferRich
						draftKey={draftKey}
						onValueChange={setBodyText}
					/>
					<div className="flex justify-end gap-2">
						<Button tone="ghost" size="sm" onPress={tryCancel}>
							<Trans>取消</Trans>
						</Button>
						<Button tone="primary" size="sm" type="submit" isPending={submitting}>
							<Trans context="verb">回复</Trans>
						</Button>
					</div>
				</div>
			</Form>
			<ConfirmDialog
				isOpen={confirmDiscard}
				onOpenChange={setConfirmDiscard}
				title={t`放弃正在编写的回复？`}
				body={t`当前内容尚未发送，取消后将收起回复框。`}
				confirmLabel={t`放弃回复`}
				onConfirm={() => {
					void storeDraft(draftKey, '')
					onCancel()
				}}
			/>
		</>
	)
}

/** Exported for tests. */
export function EditPost({
	post,
	bodyMax,
	onDone,
	compact = false,
}: {
	post: PostDto
	bodyMax: number | undefined
	onDone: () => void
	/** Inside a floor's replies: no padding of its own. */
	compact?: boolean
}) {
	const { t } = useLingui()
	useActiveEditor(true)
	const fetcher = useFetcher<{
		ok?: boolean
		error?: string
		postId?: string
		conflict?: boolean
	}>()
	const { revalidate } = useRevalidator()
	const submitting = fetcher.state !== 'idle'
	// The version being edited. The page may load a newer one meanwhile; taking its time along would
	// let this text overwrite it unasked.
	const [opened] = useState(post)
	const [base, setBase] = useState(post.editedAt ?? '')
	const [value, setValue] = useState(opened.body)
	const [wasSubmitting, setWasSubmitting] = useState(false)
	const [unexpectedFailure, setUnexpectedFailure] = useState<string | undefined>(undefined)
	const [confirmDiscard, setConfirmDiscard] = useState(false)
	const error = fetcher.state === 'idle' ? (fetcher.data?.error ?? unexpectedFailure) : undefined

	// Refused over a newer version: load it, show it, and let the next save replace it knowingly.
	const conflict = fetcher.data?.conflict === true
	useEffect(() => {
		if (conflict) void revalidate()
	}, [conflict, revalidate])
	const newer = conflict && post.editedAt !== opened.editedAt
	if (newer && !submitting && base !== (post.editedAt ?? '')) setBase(post.editedAt ?? '')

	if (submitting && !wasSubmitting) {
		setWasSubmitting(true)
		if (unexpectedFailure !== undefined) setUnexpectedFailure(undefined)
	} else if (!submitting && wasSubmitting) {
		setWasSubmitting(false)
		if (fetcher.data?.ok === true) {
			void storeDraft(`edit:${post.id}`, '')
			onDone()
		} else if (fetcher.data?.error === undefined) {
			setUnexpectedFailure(t`保存失败，网络异常或服务器未响应，请重试。`)
		}
	}

	const tryCancel = () => {
		if (value !== opened.body) {
			setConfirmDiscard(true)
			return
		}
		onDone()
	}

	return (
		<>
			<fetcher.Form method="post" className={`flex flex-col gap-3 ${compact ? 'py-2' : 'pt-2'}`}>
				<FormError message={error} />
				<input type="hidden" name="intent" value="edit-post" />
				<input type="hidden" name="postId" value={post.id} />
				<input type="hidden" name="baseEditedAt" value={base} />
				{newer && (
					<details className="text-meta">
						<summary className="cursor-pointer">
							<Trans>查看帖子现在的内容（再次保存会用你的内容替换它）</Trans>
						</summary>
						<pre className="border-line bg-sunken/35 mt-2 max-h-64 overflow-auto rounded-[2px] border p-3 whitespace-pre-wrap">
							{post.body}
						</pre>
					</details>
				)}
				<Composer
					label={t`编辑内容`}
					hideLabel
					required
					maxLength={bodyMax}
					defaultValue={opened.body}
					// Only a Markdown rendering can tell whether the rich editor would change the post.
					renderedHtml={opened.bodyFormat === 'markdown' ? opened.bodyHtml : undefined}
					rows={Math.min(16, Math.max(4, opened.body.split('\n').length + 1))}
					autoFocus
					busy={submitting}
					draftKey={`edit:${post.id}`}
					draftBase={base}
					onValueChange={setValue}
				/>
				<div className="flex justify-end gap-2">
					<Button tone="ghost" isDisabled={submitting} onPress={tryCancel}>
						<Trans>取消</Trans>
					</Button>
					<Button tone="primary" type="submit" isPending={submitting}>
						<Trans>保存</Trans>
					</Button>
				</div>
			</fetcher.Form>
			<ConfirmDialog
				isOpen={confirmDiscard}
				onOpenChange={setConfirmDiscard}
				title={t`放弃未保存的修改？`}
				body={t`取消编辑将还原为修改前的内容。`}
				confirmLabel={t`放弃修改`}
				onConfirm={() => {
					void storeDraft(`edit:${post.id}`, '')
					onDone()
				}}
			/>
		</>
	)
}

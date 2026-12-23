import { isRecord } from '@pluxum/domain'
import { ArrowLeft, Send } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'

import {
	useMessagesConnectionState,
	useExtensionRunning,
	useOpenMessagesConversation,
	UserAvatar,
	useSetMessagesUnread,
	type WebPluginPageDetailProps,
} from '@pluxum/sdk/web'
import {
	ActionMenu,
	apiErrorTextOfBody,
	Button,
	ConfirmDialog,
	DialogModal,
	formatDateTime,
	FormError,
	postExtJson,
	StageLink,
	Tag,
	useStageNavigate,
	useUiTimeZone,
	type MenuItem,
} from '@pluxum/ui'

import { MessagesError, messagesApi } from './api.ts'
import { MessageBody } from './message-body.tsx'
import type { MessagesOutlet } from './messages-page.tsx'
import { PeoplePicker } from './people-picker.tsx'
import {
	conversationName,
	MESSAGE_BODY_MAX,
	otherMember,
	type ConversationDetail,
	type ConversationDto,
	type MessageDto,
	type MessageUser,
} from './types.ts'

/** Adds messages that are not shown yet, keeping the order of `seq`. */
function merged(current: readonly MessageDto[], incoming: readonly MessageDto[]): MessageDto[] {
	const known = new Set(current.map((message) => message.id))
	const fresh = incoming.filter((message) => !known.has(message.id))
	if (fresh.length === 0) return [...current]
	return [...current, ...fresh].toSorted((a, b) => a.seq - b.seq)
}

/** The notification inbox's extension: its notice of a message is settled by reading it. */
const NOTIFICATIONS_EXT_ID = 'forum-notifications'

/** A time line between messages more than this far apart. */
const GAP_MS = 10 * 60_000

const DRAFTS_KEY = 'pluxum.messages.drafts'

/** Unsent text by conversation, kept while the tab is open. */
function readDrafts(): Record<string, string> {
	try {
		const saved: unknown = JSON.parse(sessionStorage.getItem(DRAFTS_KEY) ?? '{}')
		if (!isRecord(saved)) return {}
		return Object.fromEntries(
			Object.entries(saved).filter(
				(entry): entry is [string, string] => typeof entry[1] === 'string',
			),
		)
	} catch {
		return {}
	}
}

function writeDraft(conversationId: string, text: string): void {
	const { [conversationId]: _, ...others } = readDrafts()
	try {
		sessionStorage.setItem(
			DRAFTS_KEY,
			JSON.stringify(text === '' ? others : { ...others, [conversationId]: text }),
		)
	} catch {
		// Storage is full or blocked: the text lives in the box alone.
	}
}

/** `/messages/:id`: one conversation, in the pane the inbox page gives it. */
export function Conversation({
	data,
	context,
}: WebPluginPageDetailProps<ConversationDetail | null, MessagesOutlet>) {
	// The page draws a detail only for someone signed in, and loads one for them.
	if (data === null || context === undefined) return null
	return <OpenConversation loaderData={data} context={context} />
}

function OpenConversation({
	loaderData,
	context,
}: {
	loaderData: ConversationDetail
	context: MessagesOutlet
}) {
	const { viewerId, refresh } = context
	const setUnread = useSetMessagesUnread()
	const notificationsOn = useExtensionRunning(NOTIFICATIONS_EXT_ID)
	const id = loaderData.conversation.id
	// A different conversation (or a reload of this one) starts from what the loader brought.
	const [shown, setShown] = useState(loaderData)
	if (shown.conversation.id !== id) setShown(loaderData)
	const [conversation, setConversation] = useState(loaderData.conversation)
	if (conversation.id !== id) setConversation(loaderData.conversation)
	const messages = shown.conversation.id === id ? shown.messages : loaderData.messages
	const initialSeq = loaderData.messages.at(-1)?.seq ?? 0
	const list = useRef<HTMLOListElement>(null)
	const stick = useRef(true)
	const lastLayoutId = useRef<string | null>(null)
	const activeIdRef = useRef(id)
	useEffect(() => {
		activeIdRef.current = id
	}, [id])

	const connection = useMessagesConnectionState()
	useOpenMessagesConversation(id, initialSeq, (incoming) => {
		setShown((current) =>
			current.conversation.id === id
				? { ...current, messages: merged(current.messages, incoming) }
				: current,
		)
	})

	// Seen up to the newest message while the page is in view.
	const newest = messages.at(-1)?.seq ?? 0
	useEffect(() => {
		if (newest === 0) return undefined
		const mark = () => {
			if (document.visibilityState !== 'visible') return
			void (async () => {
				try {
					setUnread((await messagesApi.read(id, newest)).unread)
					// The "sent you a message" notice is settled by reading what it points to.
					if (notificationsOn) {
						await postExtJson(NOTIFICATIONS_EXT_ID, 'mark-read-path', {
							path: `/messages/${id}`,
						}).catch(() => undefined)
					}
					refresh()
				} catch {
					// Still unread; the next message or visit marks it.
				}
			})()
		}
		mark()
		document.addEventListener('visibilitychange', mark)
		return () => document.removeEventListener('visibilitychange', mark)
		// oxlint-disable-next-line react-hooks/exhaustive-deps -- refresh is a fresh closure each render; reading again per message is enough.
	}, [id, newest, setUnread, notificationsOn])

	// Tracks the scrollHeight before prepending older messages so useLayoutEffect restores synchronously.
	const prependScrollRef = useRef<number | null>(null)
	const [prependTick, setPrependTick] = useState(0)
	const [olderError, setOlderError] = useState<string | undefined>()

	// Follows new messages to the bottom unless the reader scrolled up to read older ones.
	useLayoutEffect(() => {
		if (lastLayoutId.current !== id) {
			lastLayoutId.current = id
			stick.current = true
			prependScrollRef.current = null
			setOlderError(undefined)
		}
		const element = list.current
		if (element === null) return
		if (prependScrollRef.current !== null) {
			element.scrollTop += element.scrollHeight - prependScrollRef.current
			prependScrollRef.current = null
			return
		}
		if (stick.current) element.scrollTop = element.scrollHeight
	}, [messages.length, prependTick, id])

	const { t, i18n } = useLingui()
	const [loadingOlder, setLoadingOlder] = useState(false)
	async function loadOlder() {
		const requestId = id
		const first = messages[0]
		const element = list.current
		if (first === undefined || element === null) return
		setLoadingOlder(true)
		setOlderError(undefined)
		try {
			const older = await messagesApi.get(requestId, first.seq)
			if (activeIdRef.current !== requestId) return
			const known = new Set(messages.map((message) => message.id))
			const hasFresh = older.messages.some((message) => !known.has(message.id))
			if (hasFresh) {
				prependScrollRef.current = element.scrollHeight
				stick.current = false
				setPrependTick((tick) => tick + 1)
			} else {
				prependScrollRef.current = null
			}
			setShown((current) =>
				current.conversation.id === requestId
					? {
							...current,
							hasMore: older.hasMore,
							messages: merged(older.messages, current.messages),
						}
					: current,
			)
		} catch (failure) {
			if (activeIdRef.current === requestId) {
				setOlderError(
					(failure instanceof MessagesError ? apiErrorTextOfBody(i18n, failure.body) : null) ??
						t`加载更早的消息失败，请重试`,
				)
			}
		} finally {
			if (activeIdRef.current === requestId) setLoadingOlder(false)
		}
	}

	return (
		<div className="flex h-full min-h-0 flex-col">
			<ConversationHead
				key={`head:${id}`}
				conversation={conversation}
				viewerId={viewerId}
				onChanged={(next) => {
					setConversation(next)
					refresh()
				}}
				onLeft={refresh}
			/>
			{connection === 'reconnecting' && (
				<div
					role="status"
					className="bg-warning-soft text-warning px-3 py-1 text-center text-micro"
				>
					<Trans>连接中断，正在重连…</Trans>
				</div>
			)}
			<ol
				ref={list}
				className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 py-3"
				role="log"
				onScroll={(event) => {
					const element = event.currentTarget
					stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
				}}
			>
				{shown.hasMore && (
					<li className="flex flex-col items-center gap-1 pb-2">
						<FormError message={olderError} />
						<Button
							tone="ghost"
							size="sm"
							isPending={loadingOlder}
							onPress={() => void loadOlder()}
						>
							<Trans>更早的消息</Trans>
						</Button>
					</li>
				)}
				{messages.map((message, index) => (
					<MessageItem
						key={message.id}
						message={message}
						previous={messages[index - 1]}
						mine={message.author.id === viewerId}
						group={conversation.kind === 'group'}
					/>
				))}
			</ol>
			<MessageComposer
				key={`composer:${id}`}
				conversationId={id}
				onSent={(message) => {
					if (activeIdRef.current !== message.conversationId) return
					setShown((current) => {
						if (current.conversation.id !== message.conversationId) return current
						stick.current = true
						return { ...current, messages: merged(current.messages, [message]) }
					})
					refresh()
				}}
			/>
		</div>
	)
}

function MessageItem({
	message,
	previous,
	mine,
	group,
}: {
	message: MessageDto
	previous: MessageDto | undefined
	mine: boolean
	group: boolean
}) {
	const { i18n } = useLingui()
	const timeZone = useUiTimeZone()
	const at = new Date(message.createdAt).getTime()
	const gap = previous === undefined || at - new Date(previous.createdAt).getTime() > GAP_MS
	// Consecutive messages of one person within the gap read as one block.
	const continues = !gap && previous?.author.id === message.author.id
	const time = formatDateTime(message.createdAt, i18n.locale, timeZone)
	return (
		<li className={continues ? '' : 'mt-2'}>
			{gap && <p className="text-ink-weak py-1 text-center text-micro tabular-nums">{time}</p>}
			<div className={`flex items-end gap-2 ${mine ? 'flex-row-reverse' : ''}`}>
				{!mine && (
					<span className="w-7 shrink-0">
						{!continues && (
							<StageLink to={`/u/${message.author.handle}`} tabIndex={-1} aria-hidden>
								<UserAvatar user={message.author} size="sm" />
							</StageLink>
						)}
					</span>
				)}
				<div className={`flex max-w-[78%] min-w-0 flex-col ${mine ? 'items-end' : 'items-start'}`}>
					{group && !mine && !continues && (
						<span className="text-ink-weak mb-0.5 px-1 text-micro">
							{message.author.displayName}
						</span>
					)}
					<p
						title={time}
						className={`rounded-[2px] px-3 py-1.5 text-ui leading-relaxed break-words whitespace-pre-wrap [overflow-wrap:anywhere] ${
							mine ? 'bg-accent text-page' : 'bg-control text-ink-strong'
						}`}
					>
						<MessageBody text={message.body} />
					</p>
				</div>
			</div>
		</li>
	)
}

function MessageComposer({
	conversationId,
	onSent,
}: {
	conversationId: string
	onSent: (message: MessageDto) => void
}) {
	const { t, i18n } = useLingui()
	const [text, setText] = useState('')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | undefined>()
	const field = useRef<HTMLTextAreaElement>(null)
	const mountedRef = useRef(true)
	useEffect(() => {
		mountedRef.current = true
		return () => {
			mountedRef.current = false
		}
	}, [])

	// After hydration: the server cannot know the draft.
	useEffect(() => {
		const draft = readDrafts()[conversationId]
		// oxlint-disable-next-line react/set-state-in-effect -- the server cannot read session storage, so this waits for hydration.
		if (draft !== undefined) setText((current) => (current === '' ? draft : current))
	}, [conversationId])

	function updateText(next: string) {
		setText(next)
		writeDraft(conversationId, next)
	}

	async function send() {
		const body = text.trim()
		if (body === '' || busy) return
		setBusy(true)
		setError(undefined)
		try {
			const sent = await messagesApi.send(conversationId, body)
			writeDraft(conversationId, '')
			onSent(sent)
			if (mountedRef.current) setText('')
		} catch (failure) {
			if (mountedRef.current) {
				setError(
					(failure instanceof MessagesError ? apiErrorTextOfBody(i18n, failure.body) : null) ??
						t`发送失败，请重试。`,
				)
			}
		} finally {
			if (mountedRef.current) setBusy(false)
		}
	}

	return (
		<form
			className="border-line-soft flex flex-col gap-1.5 border-t p-3"
			onSubmit={(event) => {
				event.preventDefault()
				void send()
			}}
		>
			<FormError message={error} />
			<div className="flex items-end gap-2">
				<textarea
					ref={field}
					value={text}
					rows={1}
					readOnly={busy}
					aria-busy={busy}
					maxLength={MESSAGE_BODY_MAX}
					placeholder={t`写消息…`}
					aria-label={t`消息内容`}
					onChange={(event) => updateText(event.currentTarget.value)}
					onKeyDown={(event) => {
						// Enter sends; Shift+Enter (and the IME confirming a word) adds a line.
						if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
							event.preventDefault()
							void send()
						}
					}}
					className="border-line bg-page text-ink-strong placeholder:text-ink-weak/60 hover:border-ink-weak focus:border-accent field-sizing-content max-h-40 min-h-control flex-1 resize-none rounded-[2px] border px-2.5 py-[calc((var(--h-control)_-_2px_-_1lh)/2)] text-ui leading-5 outline-none read-only:opacity-60"
				/>
				<Button
					tone="primary"
					type="submit"
					isPending={busy}
					isDisabled={busy || text.trim() === ''}
					aria-label={t`发送`}
					className="button--icon-only"
				>
					<Send aria-hidden />
				</Button>
			</div>
		</form>
	)
}

function ConversationHead({
	conversation,
	viewerId,
	onChanged,
	onLeft,
}: {
	conversation: ConversationDto
	viewerId: string
	onChanged: (next: ConversationDto) => void
	onLeft: () => void
}) {
	const { t, i18n } = useLingui()
	const navigate = useStageNavigate()
	const [dialog, setDialog] = useState<'rename' | 'add' | 'members' | 'leave' | 'block' | null>(
		null,
	)
	const [blockState, setBlockState] = useState<{ userId: string; blocked: boolean } | null>(null)
	const name = conversationName(conversation, viewerId)
	const other = conversation.kind === 'direct' ? otherMember(conversation, viewerId) : undefined
	const owner = conversation.ownerId === viewerId
	const count = conversation.members.length
	const otherId = other?.id
	const blocked = blockState !== null && blockState.userId === otherId && blockState.blocked
	useEffect(() => {
		if (otherId === undefined) return undefined
		let live = true
		void messagesApi.blockState(otherId).then(
			(state) => live && setBlockState({ userId: otherId, blocked: state.blocked }),
			() => undefined,
		)
		return () => {
			live = false
		}
	}, [otherId])
	const items: MenuItem[] =
		conversation.kind === 'group'
			? [
					{ id: 'members', label: t`成员列表`, onAction: () => setDialog('members') },
					...(owner
						? [
								{ id: 'rename', label: t`重命名`, onAction: () => setDialog('rename') },
								{ id: 'add', label: t`添加成员`, onAction: () => setDialog('add') },
							]
						: []),
					{ id: 'leave', label: t`退出群聊`, danger: true, onAction: () => setDialog('leave') },
				]
			: other !== undefined
				? [
						{
							id: 'block',
							label: blocked ? t`解除屏蔽` : t`屏蔽该用户`,
							danger: !blocked,
							onAction: () => setDialog('block'),
						},
					]
				: []
	const fail = (failure: unknown) =>
		(failure instanceof MessagesError ? apiErrorTextOfBody(i18n, failure.body) : null) ??
		t`操作失败，请重试`

	return (
		<header className="border-line-soft flex h-12 shrink-0 items-center gap-2 border-b px-2">
			<StageLink
				to="/messages"
				aria-label={t`返回私信列表`}
				className="text-ink-weak hover:text-ink-strong hover:bg-hover inline-flex size-control items-center justify-center rounded-[2px] lg:hidden"
			>
				<ArrowLeft aria-hidden size={16} />
			</StageLink>
			<div className="min-w-0 flex-1 pl-1">
				{other !== undefined ? (
					<StageLink
						to={`/u/${other.handle}`}
						className="text-ink-strong block truncate font-bold hover:underline"
					>
						{name}
					</StageLink>
				) : (
					<button
						type="button"
						onClick={() => setDialog('members')}
						className="text-ink-strong hover:text-accent max-w-full cursor-pointer truncate text-left font-bold transition-colors"
					>
						{name} <span className="text-ink-weak font-normal tabular-nums">({count})</span>
					</button>
				)}
			</div>
			<ActionMenu label={t`会话操作`} items={items} size="md" />
			{dialog === 'rename' && (
				<TextDialog
					title={t`重命名群聊`}
					initial={conversation.title}
					confirm={t`保存`}
					onClose={() => setDialog(null)}
					onConfirm={async (title) => {
						try {
							onChanged(await messagesApi.rename(conversation.id, title))
							return null
						} catch (failure) {
							return fail(failure)
						}
					}}
				/>
			)}
			{dialog === 'add' && (
				<AddMembersDialog
					conversation={conversation}
					onClose={() => setDialog(null)}
					onAdd={async (people) => {
						try {
							onChanged(
								await messagesApi.members(conversation.id, { add: people.map((user) => user.id) }),
							)
							return null
						} catch (failure) {
							return fail(failure)
						}
					}}
				/>
			)}
			{dialog === 'members' && (
				<GroupMembersDialog
					conversation={conversation}
					viewerId={viewerId}
					isOwner={owner}
					onClose={() => setDialog(null)}
					onRemove={async (userId) => {
						try {
							onChanged(await messagesApi.members(conversation.id, { remove: [userId] }))
							return null
						} catch (failure) {
							return fail(failure)
						}
					}}
				/>
			)}
			{dialog === 'leave' && (
				<TextDialog
					title={t`退出这个群聊？`}
					confirm={t({ message: '退出', context: 'leave a group' })}
					danger
					onClose={() => setDialog(null)}
					onConfirm={async () => {
						try {
							await messagesApi.leave(conversation.id)
							onLeft()
							void navigate('/messages')
							return null
						} catch (failure) {
							return fail(failure)
						}
					}}
				/>
			)}
			{dialog === 'block' && other !== undefined && (
				<TextDialog
					title={
						blocked ? t`解除屏蔽「${other.displayName}」？` : t`屏蔽「${other.displayName}」？`
					}
					confirm={blocked ? t`解除屏蔽` : t`屏蔽`}
					danger={!blocked}
					onClose={() => setDialog(null)}
					onConfirm={async () => {
						try {
							const next = !blocked
							const result = await messagesApi.block(other.id, next)
							setBlockState({ userId: other.id, blocked: result.blocked })
							return null
						} catch (failure) {
							return fail(failure)
						}
					}}
				/>
			)}
		</header>
	)
}

/** A small dialog that confirms, optionally asking for one line of text first. */
function TextDialog({
	title,
	initial,
	confirm,
	danger = false,
	onClose,
	onConfirm,
}: {
	title: string
	/** Given: the dialog asks for text, starting from this. */
	initial?: string
	confirm: string
	danger?: boolean
	onClose: () => void
	/** Resolves to an error to show, or null when done. */
	onConfirm: (text: string) => Promise<string | null>
}) {
	const { t } = useLingui()
	const [text, setText] = useState(initial ?? '')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	async function submit() {
		if (busy) return
		setBusy(true)
		setError(null)
		const failure = await onConfirm(text)
		setBusy(false)
		if (failure === null) onClose()
		else setError(failure)
	}
	return (
		<DialogModal
			isOpen
			onOpenChange={(next) => {
				if (!next && !busy) onClose()
			}}
			onSubmit={(event) => {
				event.preventDefault()
				void submit()
			}}
			title={title}
			footer={
				<>
					<Button tone="ghost" isDisabled={busy} onPress={onClose}>
						<Trans>取消</Trans>
					</Button>
					<Button tone={danger ? 'danger' : 'primary'} type="submit" isPending={busy}>
						{confirm}
					</Button>
				</>
			}
		>
			{(initial !== undefined || error !== null) && (
				<>
					<FormError message={error ?? undefined} />
					{initial !== undefined && (
						<input
							type="text"
							value={text}
							maxLength={40}
							disabled={busy}
							aria-label={t`群聊名称`}
							onChange={(event) => setText(event.currentTarget.value)}
							className="border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent h-control w-full rounded-[2px] border px-2.5 text-ui outline-none disabled:opacity-60"
						/>
					)}
				</>
			)}
		</DialogModal>
	)
}

function AddMembersDialog({
	conversation,
	onClose,
	onAdd,
}: {
	conversation: ConversationDto
	onClose: () => void
	onAdd: (people: readonly MessageUser[]) => Promise<string | null>
}) {
	const { t } = useLingui()
	const [picked, setPicked] = useState<MessageUser[]>([])
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	async function submit() {
		if (busy || picked.length === 0) return
		setBusy(true)
		setError(null)
		const failure = await onAdd(picked)
		setBusy(false)
		if (failure === null) onClose()
		else setError(failure)
	}
	return (
		<DialogModal
			isOpen
			onOpenChange={(next) => {
				if (!next && !busy) onClose()
			}}
			onSubmit={(event) => {
				event.preventDefault()
				void submit()
			}}
			title={t`添加成员`}
			footer={
				<>
					<Button tone="ghost" isDisabled={busy} onPress={onClose}>
						<Trans>取消</Trans>
					</Button>
					<Button
						tone="primary"
						type="submit"
						isPending={busy}
						isDisabled={picked.length === 0 || busy}
					>
						<Trans>添加</Trans>
					</Button>
				</>
			}
		>
			<p className="text-ink-weak text-meta">
				<Trans>新加入的成员可以看到本群的全部历史消息。</Trans>
			</p>
			<FormError message={error ?? undefined} />
			<PeoplePicker
				picked={picked}
				onChange={setPicked}
				exclude={conversation.members.map((member) => member.id)}
				max={Math.max(0, 20 - conversation.members.length)}
			/>
		</DialogModal>
	)
}

function GroupMembersDialog({
	conversation,
	viewerId,
	isOwner,
	onClose,
	onRemove,
}: {
	conversation: ConversationDto
	viewerId: string
	isOwner: boolean
	onClose: () => void
	onRemove: (userId: string) => Promise<string | null>
}) {
	const { t } = useLingui()
	const [confirmTarget, setConfirmTarget] = useState<MessageUser | null>(null)
	const [busyId, setBusyId] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const members = [...conversation.members].toSorted((a, b) => {
		if (a.id === conversation.ownerId) return -1
		if (b.id === conversation.ownerId) return 1
		return a.displayName.localeCompare(b.displayName)
	})
	const removeName = confirmTarget?.displayName ?? ''
	return (
		<>
			<DialogModal
				isOpen
				onOpenChange={(next) => !next && onClose()}
				title={<Trans>群聊成员 ({members.length})</Trans>}
				footerClassName="flex justify-end"
				footer={
					<Button tone="ghost" onPress={onClose}>
						<Trans>关闭</Trans>
					</Button>
				}
			>
				<FormError message={error ?? undefined} />
				<ul className="divide-line-soft max-h-72 divide-y overflow-y-auto">
					{members.map((member) => {
						const isGroupOwner = member.id === conversation.ownerId
						const isViewer = member.id === viewerId
						return (
							<li key={member.id} className="flex items-center justify-between gap-2 py-2">
								<StageLink
									to={`/u/${member.handle}`}
									onClick={onClose}
									className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
								>
									<UserAvatar user={member} size="sm" />
									<span className="text-ink-strong truncate text-ui font-bold">
										{member.displayName}
									</span>
									<span className="text-ink-weak truncate font-mono text-meta">
										@{member.handle}
									</span>
								</StageLink>
								<div className="flex shrink-0 items-center gap-1.5">
									{isGroupOwner && (
										<Tag tone="accent">
											<Trans>群主</Trans>
										</Tag>
									)}
									{isViewer && (
										<Tag tone="neutral">
											<Trans>我</Trans>
										</Tag>
									)}
									{isOwner && !isViewer && (
										<Button
											size="sm"
											tone="ghost"
											className="text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]"
											isPending={busyId === member.id}
											onPress={() => {
												setError(null)
												setConfirmTarget(member)
											}}
										>
											<Trans>移除</Trans>
										</Button>
									)}
								</div>
							</li>
						)
					})}
				</ul>
			</DialogModal>
			<ConfirmDialog
				isOpen={confirmTarget !== null}
				onOpenChange={(next) => {
					if (!next) setConfirmTarget(null)
				}}
				title={t`将「${removeName}」移出群聊？`}
				confirmLabel={t`移除`}
				isPending={busyId !== null}
				error={error ?? undefined}
				onConfirm={async () => {
					if (confirmTarget === null) return
					setBusyId(confirmTarget.id)
					const failure = await onRemove(confirmTarget.id)
					setBusyId(null)
					if (failure !== null) {
						setError(failure)
						throw new Error(failure)
					}
					setConfirmTarget(null)
				}}
			/>
		</>
	)
}

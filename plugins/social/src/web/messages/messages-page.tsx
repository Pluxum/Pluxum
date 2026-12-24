import { loginHref } from '@pluxum/domain'
import { LogIn, MessagesSquare, PenSquare, Users } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import {
	defineWebPluginPage,
	SidePanes,
	useMessagesVersion,
	useMeta,
	UserAvatar,
	useSetMessagesUnread,
	type WebPluginPageProps,
} from '@pluxum/sdk/web'
import {
	apiErrorTextOfBody,
	Button,
	ButtonAnchor,
	DialogModal,
	EmptyState,
	FormError,
	IconButton,
	PageHeader,
	StageLink,
	Timestamp,
	useStageNavigate,
} from '@pluxum/ui'

import { MessagesError, messagesApi } from './api.ts'
import { Conversation } from './conversation.tsx'
import { PeoplePicker } from './people-picker.tsx'
import {
	conversationName,
	MESSAGES_EXT_ID,
	otherMember,
	type ConversationDetail,
	type ConversationDto,
	type ConversationList,
	type MessageUser,
} from './types.ts'

/** What the page shows: the viewer's conversations, or the sign-in prompt (`viewerId` null). */
export type MessagesPageData = Readonly<{
	viewerId: string | null
	list: ConversationList | null
}>

/** What the open conversation tells the list around it. */
export type MessagesOutlet = Readonly<{
	viewerId: string
	/** The conversation changed here (read, sent, renamed, left): the list reloads. */
	refresh: () => void
}>

function Messages({
	data,
	params,
	renderDetail,
}: WebPluginPageProps<MessagesPageData, MessagesOutlet>) {
	const { t } = useLingui()
	const auth = useMeta()?.auth
	const setUnread = useSetMessagesUnread()
	const { viewerId } = data
	const open = renderDetail === null ? undefined : params.id
	const [list, setList] = useState(data.list)
	// Every visit brings the list again (the page's loader runs with each conversation): take it
	// over, then let the live connection keep it current.
	const [loaded, setLoaded] = useState(data.list)
	if (data.list !== loaded) {
		setLoaded(data.list)
		setList(data.list)
	}
	const [starting, setStarting] = useState(false)
	const version = useMessagesVersion(viewerId !== null)
	const [refreshes, setRefreshes] = useState(0)

	useEffect(() => {
		if (version === 0 && refreshes === 0) return undefined
		let live = true
		void (async () => {
			try {
				const next = await messagesApi.list()
				if (!live) return
				setList(next)
				setUnread(next.unread)
			} catch {
				// The list stays as it was; the next message tries again.
			}
		})()
		return () => {
			live = false
		}
	}, [version, refreshes, setUnread])

	if (viewerId === null || list === null) {
		return (
			<SidePanes label={t`会话`} aside={null} open>
				<PageHeader title={t`私信`} />
				<EmptyState
					icon={LogIn}
					title={t`请先登录`}
					action={
						<ButtonAnchor href={loginHref(auth, '/messages')} tone="primary" size="sm">
							<Trans>登录</Trans>
						</ButtonAnchor>
					}
				/>
			</SidePanes>
		)
	}

	const outlet: MessagesOutlet = { viewerId, refresh: () => setRefreshes((count) => count + 1) }
	const startChat = (
		<Button tone="primary" size="sm" onPress={() => setStarting(true)}>
			<PenSquare aria-hidden />
			<Trans>发起聊天</Trans>
		</Button>
	)
	return (
		<>
			<SidePanes
				label={t`会话`}
				open={open !== undefined}
				fill
				aside={
					<>
						<PageHeader
							title={t`私信`}
							actions={
								<IconButton label={t`发起聊天`} onPress={() => setStarting(true)}>
									<PenSquare aria-hidden />
								</IconButton>
							}
						/>
						{list.items.length === 0 ? (
							<p className="text-ink-weak py-8 text-center text-ui">
								<Trans>暂无私信</Trans>
							</p>
						) : (
							<nav aria-label={t`会话`} className="-mx-4 lg:-mx-2">
								<ul className="max-lg:divide-line-soft max-lg:divide-y lg:space-y-0.5">
									{list.items.map((conversation) => (
										<ConversationRow
											key={conversation.id}
											conversation={conversation}
											viewerId={viewerId}
											active={conversation.id === open}
										/>
									))}
								</ul>
							</nav>
						)}
					</>
				}
			>
				{renderDetail === null ? (
					<div className="m-auto w-full max-w-sm px-4">
						<EmptyState
							icon={MessagesSquare}
							title={list.items.length === 0 ? t`暂无私信` : t`选择一个会话`}
							action={startChat}
						/>
					</div>
				) : (
					renderDetail(outlet)
				)}
			</SidePanes>
			{starting && (
				<StartDialog
					viewerId={viewerId}
					onCreated={outlet.refresh}
					onClose={() => setStarting(false)}
				/>
			)}
		</>
	)
}

function ConversationRow({
	conversation,
	viewerId,
	active,
}: {
	conversation: ConversationDto
	viewerId: string
	active: boolean
}) {
	const { t } = useLingui()
	const name = conversationName(conversation, viewerId)
	const other = conversation.kind === 'direct' ? otherMember(conversation, viewerId) : undefined
	const last = conversation.lastMessage
	const preview =
		last === null
			? ''
			: conversation.kind === 'group' || last.author.id === viewerId
				? `${last.author.id === viewerId ? t`我` : last.author.displayName}：${last.body}`
				: last.body
	return (
		<li>
			<StageLink
				to={`/messages/${conversation.id}`}
				aria-current={active ? 'page' : undefined}
				className={`flex items-center gap-3 rounded-[2px] px-4 py-2.5 lg:px-2 ${active ? 'bg-selected' : 'hover:bg-hover'}`}
			>
				{other !== undefined ? (
					<UserAvatar user={other} />
				) : (
					<span className="bg-control text-ink-weak flex size-9 shrink-0 items-center justify-center rounded-full">
						<Users aria-hidden size={16} />
					</span>
				)}
				<span className="min-w-0 flex-1">
					<span className="flex items-baseline gap-2">
						<span className="text-ink-strong min-w-0 flex-1 truncate font-bold">{name}</span>
						<Timestamp iso={conversation.updatedAt} className="text-ink-weak shrink-0 text-micro" />
					</span>
					<span className="flex items-center gap-2">
						<span className="text-ink-weak min-w-0 flex-1 truncate text-meta">{preview}</span>
						{conversation.unread > 0 && (
							<span className="bg-accent text-page min-w-5 shrink-0 rounded-[2px] px-1 text-center text-micro leading-5 font-bold tabular-nums">
								{conversation.unread > 99 ? '99+' : conversation.unread}
							</span>
						)}
					</span>
				</span>
			</StageLink>
		</li>
	)
}

const GROUP_MAX = 20

/** Picks people: one starts a direct conversation, more start a group with an optional name. */
function StartDialog({
	viewerId,
	onCreated,
	onClose,
}: {
	viewerId: string
	onCreated: () => void
	onClose: () => void
}) {
	const { t, i18n } = useLingui()
	const navigate = useStageNavigate()
	const [picked, setPicked] = useState<MessageUser[]>([])
	const [title, setTitle] = useState('')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | undefined>()
	const mountedRef = useRef(true)
	useEffect(() => {
		mountedRef.current = true
		return () => {
			mountedRef.current = false
		}
	}, [])
	const group = picked.length > 1

	async function start() {
		if (busy || picked.length === 0) return
		setBusy(true)
		setError(undefined)
		try {
			const first = picked[0]
			if (first === undefined) return
			const { id } = group
				? await messagesApi.group(
						title,
						picked.map((user) => user.id),
					)
				: await messagesApi.start(first.id)
			onCreated()
			if (mountedRef.current) {
				onClose()
				void navigate(`/messages/${id}`)
			}
		} catch (failure) {
			if (mountedRef.current) {
				setError(
					(failure instanceof MessagesError ? apiErrorTextOfBody(i18n, failure.body) : null) ??
						t`操作失败，请重试`,
				)
			}
		} finally {
			if (mountedRef.current) setBusy(false)
		}
	}

	return (
		<DialogModal
			isOpen
			onOpenChange={(next) => {
				if (!next && !busy) onClose()
			}}
			onSubmit={(event) => {
				event.preventDefault()
				void start()
			}}
			title={<Trans>发起聊天</Trans>}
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
						{group ? <Trans>创建群聊</Trans> : <Trans>开始</Trans>}
					</Button>
				</>
			}
		>
			<FormError message={error} />
			<PeoplePicker picked={picked} onChange={setPicked} exclude={[viewerId]} max={GROUP_MAX - 1} />
			{group && (
				<input
					type="text"
					value={title}
					disabled={busy}
					maxLength={40}
					placeholder={t`群聊名称（可选）`}
					aria-label={t`群聊名称`}
					onChange={(event) => setTitle(event.currentTarget.value)}
					className="border-line bg-page text-ink-strong placeholder:text-ink-weak/60 hover:border-ink-weak focus:border-accent h-control w-full rounded-[2px] border px-2.5 text-ui outline-none disabled:opacity-60"
				/>
			)}
		</DialogModal>
	)
}

/**
 * `/messages` and `/messages/:id`: the conversations as the page's second column, beside the open
 * one (one at a time on a phone). The page keeps the list and starts conversations; the detail is the conversation.
 * 404 while Pluxum Messages is stopped.
 */
export const messagesPage = defineWebPluginPage<
	MessagesPageData,
	ConversationDetail | null,
	MessagesOutlet
>({
	path: '/messages',
	nav: true,
	aside: true,
	async loader({ api, meta, i18n }) {
		const title = tm(i18n)`私信`
		const viewerId = meta.viewer.user?.id ?? null
		if (viewerId === null) return { data: { viewerId, list: null }, title }
		const list = api.orThrow(await api.call<ConversationList>(`/ext/${MESSAGES_EXT_ID}/list`))
		return { data: { viewerId, list }, title }
	},
	component: Messages,
	detail: {
		path: ':id',
		async loader({ params, api, meta }) {
			// A visitor sees the sign-in prompt, which has no conversation to show.
			if (meta.viewer.user === null) return { data: null }
			const query = new URLSearchParams({ id: params.id ?? '' })
			const detail = api.orThrow(
				await api.call<ConversationDetail>(`/ext/${MESSAGES_EXT_ID}/get?${query}`),
			)
			return { data: detail }
		},
		component: Conversation,
	},
})

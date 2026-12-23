import { formatUnreadBadge, type MetaDto, type UserDto, type UserProfileDto } from '@pluxum/domain'
import { MessageCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLocation } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { useMessagesUnread, useViewer } from '@pluxum/sdk/web'
import {
	apiErrorTextOfBody,
	Button,
	FormError,
	NativeSelect,
	Panel,
	SectionLabel,
	StageLink,
	useStageNavigate,
} from '@pluxum/ui'
import { MessagesError, messagesApi, type MessageAllow } from './api.ts'

/** `shell.actions`: the inbox of private messages, with the unread count kept live. */
export function MessagesButton({ meta }: { meta: MetaDto | null }) {
	const { t } = useLingui()
	const viewer = useViewer()
	const location = useLocation()
	const signedIn = (meta?.viewer.user ?? viewer?.user) != null
	const unread = useMessagesUnread(signedIn)
	if (!signedIn) return null
	const badge = formatUnreadBadge(unread)
	const active = location.pathname.startsWith('/messages')
	const label = unread > 0 ? t`私信（${unread} 条未读）` : t`私信`
	return (
		<StageLink
			to="/messages"
			aria-label={label}
			title={label}
			className={`button button--ghost button--icon-only relative ${active ? 'bg-selected text-ink-strong' : 'text-ink-weak hover:text-ink-strong'}`}
		>
			<MessageCircle aria-hidden />
			{badge !== null && (
				<span
					key={badge}
					className="bg-accent text-page animate-pop-in absolute top-0.5 right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-[2px] px-1 text-micro leading-none font-bold tabular-nums"
				>
					{badge}
				</span>
			)}
		</StageLink>
	)
}

/** `user.header`: 「私信」 beside another member's name. */
export function MessageUserButton({ user }: { user: UserDto; compact: boolean }) {
	const { t, i18n } = useLingui()
	const navigate = useStageNavigate()
	const viewer = useViewer()
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | undefined>()
	const [blocked, setBlocked] = useState<boolean | null>(null)
	const isOther = viewer?.user != null && viewer.user.id !== user.id

	useEffect(() => {
		if (!isOther) return undefined
		let live = true
		void messagesApi.blockState(user.id).then(
			(state) => live && setBlocked(state.blocked),
			() => undefined,
		)
		return () => {
			live = false
		}
	}, [isOther, user.id])

	if (!isOther) return null

	async function start() {
		setBusy(true)
		setError(undefined)
		try {
			const { id } = await messagesApi.start(user.id)
			void navigate(`/messages/${id}`)
		} catch (failure) {
			setError(
				(failure instanceof MessagesError ? apiErrorTextOfBody(i18n, failure.body) : null) ??
					t`操作失败，请重试`,
			)
		} finally {
			setBusy(false)
		}
	}

	async function toggleBlock() {
		setBusy(true)
		setError(undefined)
		try {
			const result = await messagesApi.block(user.id, blocked !== true)
			setBlocked(result.blocked)
		} catch (failure) {
			setError(
				(failure instanceof MessagesError ? apiErrorTextOfBody(i18n, failure.body) : null) ??
					t`操作失败，请重试`,
			)
		} finally {
			setBusy(false)
		}
	}

	return (
		<div className="flex flex-wrap items-center gap-2 text-meta">
			<Button tone="secondary" size="sm" isPending={busy} onPress={() => void start()}>
				<MessageCircle aria-hidden />
				<Trans context="verb">私信</Trans>
			</Button>
			{blocked !== null && (
				<Button tone="ghost" size="sm" isDisabled={busy} onPress={() => void toggleBlock()}>
					{blocked ? <Trans>解除屏蔽</Trans> : <Trans>屏蔽</Trans>}
				</Button>
			)}
			{error !== undefined && (
				<span role="alert" className="text-danger basis-full">
					{error}
				</span>
			)}
		</div>
	)
}

/** `user.profile.tabs` (own profile only): who may start a conversation with me, and blocked users. */
export function MessageSettings({ profile }: { profile: UserProfileDto }) {
	const { t, i18n } = useLingui()
	const viewer = useViewer()
	const isSelf = viewer?.user?.id === profile.user.id
	const [allow, setAllow] = useState<MessageAllow | null>(null)
	const [attempt, setAttempt] = useState(0)
	const [failed, setFailed] = useState<{ attempt: number; error: string } | null>(null)
	const loadError = failed?.attempt === attempt ? failed.error : undefined
	const [blockedUsers, setBlockedUsers] = useState<
		Array<{ id: string; handle: string; displayName: string }>
	>([])
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | undefined>()

	useEffect(() => {
		if (!isSelf) return undefined
		let live = true
		const load = async () => {
			try {
				const [settings, blocks] = await Promise.all([messagesApi.settings(), messagesApi.blocks()])
				if (!live) return
				setAllow(settings.allow)
				setBlockedUsers(blocks.items)
			} catch (failure) {
				if (!live) return
				const known =
					failure instanceof MessagesError ? apiErrorTextOfBody(i18n, failure.body) : null
				setFailed({ attempt, error: known ?? t`加载私信设置失败` })
			}
		}
		void load()
		return () => {
			live = false
		}
	}, [isSelf, attempt, i18n, t])

	if (!isSelf) return null
	if (loadError !== undefined) {
		return (
			<section aria-labelledby="message-settings-heading">
				<SectionLabel>
					<span id="message-settings-heading">
						<Trans>私信</Trans>
					</span>
				</SectionLabel>
				<Panel className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5">
					<FormError message={loadError} />
					<Button tone="secondary" size="sm" onPress={() => setAttempt(attempt + 1)}>
						<Trans>重试</Trans>
					</Button>
				</Panel>
			</section>
		)
	}
	if (allow === null) return null

	async function change(next: MessageAllow) {
		setBusy(true)
		setError(undefined)
		try {
			setAllow((await messagesApi.setAllow(next)).allow)
		} catch (failure) {
			setError(
				(failure instanceof MessagesError ? apiErrorTextOfBody(i18n, failure.body) : null) ??
					t`操作失败，请重试`,
			)
		} finally {
			setBusy(false)
		}
	}

	async function unblock(userId: string) {
		setBusy(true)
		setError(undefined)
		try {
			await messagesApi.block(userId, false)
			setBlockedUsers((items) => items.filter((item) => item.id !== userId))
		} catch (failure) {
			setError(
				(failure instanceof MessagesError ? apiErrorTextOfBody(i18n, failure.body) : null) ??
					t`操作失败，请重试`,
			)
		} finally {
			setBusy(false)
		}
	}

	return (
		<section aria-labelledby="message-settings-heading">
			<SectionLabel>
				<span id="message-settings-heading">
					<Trans>私信</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-2.5 px-4 py-2.5">
				<FormError message={error} />
				<label className="text-ink flex flex-wrap items-center justify-between gap-2.5">
					<span>{t`谁可以给我发私信`}</span>
					<NativeSelect
						value={allow}
						disabled={busy}
						onChange={(event) => {
							const value = event.currentTarget.value
							if (value === 'everyone' || value === 'following' || value === 'nobody')
								void change(value)
						}}
					>
						<option value="everyone">{t`所有人`}</option>
						<option value="following">{t`我关注的人`}</option>
						<option value="nobody">{t`不接收`}</option>
					</NativeSelect>
				</label>
				{blockedUsers.length > 0 && (
					<div className="border-line-soft flex flex-col gap-1.5 border-t pt-2.5">
						<span className="text-ink-weak text-meta">
							<Trans>已屏蔽的用户</Trans>
						</span>
						<ul className="flex flex-col gap-1">
							{blockedUsers.map((person) => (
								<li key={person.id} className="flex items-center justify-between gap-2">
									<StageLink
										to={`/u/${person.handle}`}
										className="text-ink-strong truncate text-ui hover:underline"
									>
										{person.displayName}{' '}
										<span className="text-ink-weak font-mono text-meta">@{person.handle}</span>
									</StageLink>
									<Button
										tone="ghost"
										size="sm"
										isDisabled={busy}
										onPress={() => void unblock(person.id)}
									>
										<Trans>解除屏蔽</Trans>
									</Button>
								</li>
							))}
						</ul>
					</div>
				)}
			</Panel>
		</section>
	)
}

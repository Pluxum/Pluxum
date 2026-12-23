import { isRecord, type UserProfileDto } from '@pluxum/domain'
import { UserMinus, UserPlus } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { useViewer } from '@pluxum/sdk/web'
import {
	Button,
	ConfirmDialog,
	FormError,
	Panel,
	SectionLabel,
	Tag,
	getForumJson,
	postExtJson,
} from '@pluxum/ui'

const EXT_ID = 'forum-activitypub'

type ActorSummary = Readonly<{
	actorUri: string
	inboxUri?: string
	status?: string
}>

type ActivityPubStatus = Readonly<{
	enabled: boolean
	fediverseHandle: string
	actorUri: string
	followersCount: number
	followingCount: number
	followers: ActorSummary[]
	following: ActorSummary[]
}>

function parseActorList(raw: unknown): ActorSummary[] {
	if (!Array.isArray(raw)) return []
	return raw.flatMap((entry: unknown) =>
		isRecord(entry) && typeof entry.actorUri === 'string'
			? [
					{
						actorUri: entry.actorUri,
						inboxUri: typeof entry.inboxUri === 'string' ? entry.inboxUri : undefined,
						status: typeof entry.status === 'string' ? entry.status : undefined,
					},
				]
			: [],
	)
}

function parseStatus(raw: unknown): ActivityPubStatus | null {
	if (
		!isRecord(raw) ||
		typeof raw.enabled !== 'boolean' ||
		typeof raw.fediverseHandle !== 'string' ||
		typeof raw.actorUri !== 'string' ||
		typeof raw.followersCount !== 'number' ||
		typeof raw.followingCount !== 'number'
	) {
		return null
	}
	return {
		enabled: raw.enabled,
		fediverseHandle: raw.fediverseHandle,
		actorUri: raw.actorUri,
		followersCount: raw.followersCount,
		followingCount: raw.followingCount,
		followers: parseActorList(raw.followers),
		following: parseActorList(raw.following),
	}
}

/**
 * `user.profile.tabs`: displays Fediverse Actor URI, followers/following lists, and (for the
 * profile owner) remote follow/unfollow controls.
 */
export function FediverseTab({ profile }: { profile: UserProfileDto }) {
	const { t, i18n } = useLingui()
	const [searchParams] = useSearchParams()
	const inSettings = searchParams.get('tab') === 'settings'
	const viewer = useViewer()?.user ?? null
	const isSelf = viewer?.id === profile.user.id
	const queryClient = useQueryClient()
	const [acct, setAcct] = useState('')
	const [confirmUnfollow, setConfirmUnfollow] = useState<string | null>(null)

	const statusQuery = useQuery({
		queryKey: [EXT_ID, 'status', profile.user.handle],
		enabled: !inSettings || isSelf,
		queryFn: async ({ signal }) =>
			parseStatus(
				await getForumJson(
					`/ext/${EXT_ID}/status?handle=${encodeURIComponent(profile.user.handle)}`,
					signal,
				),
			),
	})

	const followMutation = useMutation({
		mutationFn: async (handleAcct: string) => {
			await postExtJson(EXT_ID, 'follow', { acct: handleAcct }, { i18n })
		},
		onMutate: () => {
			unfollowMutation.reset()
		},
		onSuccess: () => {
			setAcct('')
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'status', profile.user.handle] })
		},
	})

	const unfollowMutation = useMutation({
		mutationFn: async (actorUri: string) => {
			await postExtJson(EXT_ID, 'unfollow', { actorUri }, { i18n })
		},
		onMutate: () => {
			followMutation.reset()
		},
		onSuccess: () => {
			setConfirmUnfollow(null)
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'status', profile.user.handle] })
		},
	})

	if (inSettings && !isSelf) return null

	if (statusQuery.isLoading) {
		return (
			<section aria-labelledby="fediverse-heading">
				<SectionLabel>
					<span id="fediverse-heading">
						{inSettings ? <Trans>联邦社交关注管理</Trans> : <Trans>联邦社交</Trans>}
					</span>
				</SectionLabel>
				<Panel className="text-ink-weak px-4 py-3 text-meta">
					<Trans>加载中…</Trans>
				</Panel>
			</section>
		)
	}

	if (statusQuery.isError) {
		return (
			<section aria-labelledby="fediverse-heading">
				<SectionLabel>
					<span id="fediverse-heading">
						{inSettings ? <Trans>联邦社交关注管理</Trans> : <Trans>联邦社交</Trans>}
					</span>
				</SectionLabel>
				<Panel className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
					<span className="text-danger text-meta">
						<Trans>联邦社交状态加载失败</Trans>
					</span>
					<Button size="sm" tone="secondary" onPress={() => void statusQuery.refetch()}>
						<Trans>重试</Trans>
					</Button>
				</Panel>
			</section>
		)
	}

	const status = statusQuery.data
	if (!status || !status.enabled) return null

	const followError =
		followMutation.error instanceof Error ? followMutation.error.message : undefined
	const unfollowError =
		unfollowMutation.error instanceof Error ? unfollowMutation.error.message : undefined

	if (inSettings) {
		return (
			<section aria-labelledby="fediverse-settings-heading">
				<SectionLabel>
					<span id="fediverse-settings-heading">
						<Trans>联邦社交关注管理</Trans>
					</span>
				</SectionLabel>
				<Panel className="flex flex-col gap-3 px-4 py-3">
					<p className="text-ink-weak text-meta">
						<Trans>联邦标识：</Trans>
						<span className="text-ink-strong font-bold">{status.fediverseHandle}</span>
					</p>
					<form
						onSubmit={(event) => {
							event.preventDefault()
							const trimmed = acct.trim()
							if (!trimmed || followMutation.isPending) return
							followMutation.mutate(trimmed)
						}}
						className="flex flex-wrap items-center gap-2"
					>
						<input
							type="text"
							aria-label={t`远程联邦账号`}
							value={acct}
							onChange={(event) => setAcct(event.target.value)}
							placeholder={t`@user@mastodon.social`}
							className="input min-w-0 basis-48 flex-1"
						/>
						<Button
							type="submit"
							size="md"
							tone="secondary"
							isPending={followMutation.isPending}
							isDisabled={followMutation.isPending || acct.trim() === ''}
						>
							<UserPlus aria-hidden />
							<Trans>跨站关注</Trans>
						</Button>
					</form>
					<FormError message={followError} />
					<FormError message={unfollowError} />
					{status.following.length > 0 && (
						<div className="border-line-soft border-t pt-2.5">
							<div className="label mb-1.5">
								<Trans>已关注的远程账号</Trans>
							</div>
							<ul className="divide-y divide-line-soft text-meta">
								{status.following.map((target) => (
									<li
										key={target.actorUri}
										className="flex items-center justify-between gap-2 py-1.5"
									>
										<span className="text-ink min-w-0 truncate">{target.actorUri}</span>
										<div className="flex shrink-0 items-center gap-2">
											{target.status && (
												<Tag tone={target.status === 'accepted' ? 'success' : 'neutral'}>
													{target.status === 'accepted'
														? t`已接受`
														: target.status === 'pending'
															? t`待确认`
															: target.status}
												</Tag>
											)}
											<Button
												size="sm"
												tone="ghost"
												className="text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]"
												isDisabled={unfollowMutation.isPending}
												onPress={() => {
													unfollowMutation.reset()
													setConfirmUnfollow(target.actorUri)
												}}
											>
												<UserMinus aria-hidden />
												<Trans>取关</Trans>
											</Button>
										</div>
									</li>
								))}
							</ul>
						</div>
					)}
				</Panel>
				<ConfirmDialog
					isOpen={confirmUnfollow !== null}
					onOpenChange={(next) => {
						if (!next) setConfirmUnfollow(null)
					}}
					title={t`取消关注该远程账号？`}
					body={confirmUnfollow ?? ''}
					confirmLabel={t`确认取关`}
					isPending={unfollowMutation.isPending}
					error={unfollowError}
					onConfirm={async () => {
						if (confirmUnfollow !== null) {
							await unfollowMutation.mutateAsync(confirmUnfollow)
						}
					}}
				/>
			</section>
		)
	}

	return (
		<section aria-labelledby="fediverse-heading">
			<SectionLabel>
				<span id="fediverse-heading">
					<Trans>联邦社交</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-3 px-4 py-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-col gap-0.5">
						<span className="text-ink-strong text-ui font-bold">{status.fediverseHandle}</span>
						<code className="text-ink-weak text-meta break-all">{status.actorUri}</code>
					</div>
					<div className="text-ink-weak flex items-center gap-4 text-meta tabular-nums">
						<span>
							<Trans>联邦关注者 {status.followersCount}</Trans>
						</span>
						<span>
							<Trans>跨站关注 {status.followingCount}</Trans>
						</span>
					</div>
				</div>

				{status.following.length > 0 && (
					<div className="border-line-soft border-t pt-2.5">
						<div className="label mb-1.5">
							<Trans>已关注的远程账号</Trans>
						</div>
						<ul className="divide-y divide-line-soft text-meta">
							{status.following.map((target) => (
								<li
									key={target.actorUri}
									className="flex items-center justify-between gap-2 py-1.5"
								>
									<span className="text-ink min-w-0 truncate">{target.actorUri}</span>
									{target.status && (
										<Tag tone={target.status === 'accepted' ? 'success' : 'neutral'}>
											{target.status === 'accepted'
												? t`已接受`
												: target.status === 'pending'
													? t`待确认`
													: target.status}
										</Tag>
									)}
								</li>
							))}
						</ul>
					</div>
				)}

				{status.followers.length > 0 && (
					<div className="border-line-soft border-t pt-2.5">
						<div className="label mb-1.5">
							<Trans>联邦关注者</Trans>
						</div>
						<ul className="divide-y divide-line-soft text-meta">
							{status.followers.map((follower) => (
								<li key={follower.actorUri} className="text-ink truncate py-1">
									{follower.actorUri}
								</li>
							))}
						</ul>
					</div>
				)}
			</Panel>
		</section>
	)
}

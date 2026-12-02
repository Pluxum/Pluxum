import { Globe, Trash2, UserPlus } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import { FormError, Panel, SectionLabel, Tag } from '../../components/ui/display'
import { getForumJson } from '../../lib/query'
import type { loader as rootLoader } from '../../root'
import type { ExtActionResult } from '../../routes/ext-action'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-activitypub'

type ActorSummary = Readonly<{
	actorUri: string
	inboxUri: string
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

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function parseActorList(raw: unknown): ActorSummary[] {
	if (!Array.isArray(raw)) return []
	return raw.flatMap((entry: unknown) =>
		record(entry) && typeof entry.actorUri === 'string' && typeof entry.inboxUri === 'string'
			? [
					{
						actorUri: entry.actorUri,
						inboxUri: entry.inboxUri,
						status: typeof entry.status === 'string' ? entry.status : undefined,
					},
				]
			: [],
	)
}

function parseStatus(raw: unknown): ActivityPubStatus | null {
	if (
		!record(raw) ||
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

/** `user.header`: shows the member's Fediverse `@handle@domain` identity tag. */
export function FediverseHandleBadge({ user, compact }: SlotProps['user.header']) {
	const query = useQuery({
		queryKey: [EXT_ID, 'status', user.handle],
		queryFn: async ({ signal }) =>
			parseStatus(
				await getForumJson(
					`/ext/${EXT_ID}/status?handle=${encodeURIComponent(user.handle)}`,
					signal,
				),
			),
		staleTime: 60_000,
	})

	const status = query.data
	if (!status || !status.enabled || compact) return null

	return (
		<Tag tone="neutral" icon={Globe}>
			{status.fediverseHandle}
		</Tag>
	)
}

/**
 * `user.profile.tabs`: displays Fediverse Actor URI, followers/following lists, and (for the
 * profile owner) remote follow/unfollow controls.
 */
export function FediverseTab({ profile }: SlotProps['user.profile.tabs']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const isSelf = viewer?.id === profile.user.id
	const queryClient = useQueryClient()
	const [acct, setAcct] = useState('')
	const followFetcher = useFetcher<ExtActionResult>()
	const unfollowFetcher = useFetcher<ExtActionResult>()

	const statusQuery = useQuery({
		queryKey: [EXT_ID, 'status', profile.user.handle],
		queryFn: async ({ signal }) =>
			parseStatus(
				await getForumJson(
					`/ext/${EXT_ID}/status?handle=${encodeURIComponent(profile.user.handle)}`,
					signal,
				),
			),
	})

	useEffect(() => {
		if (followFetcher.state === 'idle' && followFetcher.data?.ok) {
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'status', profile.user.handle] })
		}
	}, [followFetcher.state, followFetcher.data, queryClient, profile.user.handle])

	useEffect(() => {
		if (unfollowFetcher.state === 'idle' && unfollowFetcher.data?.ok) {
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'status', profile.user.handle] })
		}
	}, [unfollowFetcher.state, unfollowFetcher.data, queryClient, profile.user.handle])

	const status = statusQuery.data
	if (!status) return null

	const followError =
		followFetcher.data && !followFetcher.data.ok ? followFetcher.data.error : undefined
	const unfollowError =
		unfollowFetcher.data && !unfollowFetcher.data.ok ? unfollowFetcher.data.error : undefined

	return (
		<section className="mt-4">
			<SectionLabel>
				<Trans>联邦社交 (ActivityPub)</Trans>
			</SectionLabel>
			<Panel className="mt-2 flex flex-col gap-3 p-4">
				{!status.enabled ? (
					<p className="text-ink-weak text-meta">
						<Trans>站点管理员尚未开启 ActivityPub 联邦互通。</Trans>
					</p>
				) : (
					<>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="flex flex-col gap-0.5">
								<span className="text-ink-strong text-ui font-medium">
									{status.fediverseHandle}
								</span>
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

						{isSelf && (
							<form
								onSubmit={(event) => {
									event.preventDefault()
									const trimmed = acct.trim()
									if (!trimmed) return
									setAcct('')
									void followFetcher.submit(JSON.stringify({ acct: trimmed }), {
										method: 'post',
										action: `/ext/${EXT_ID}/follow`,
										encType: 'application/json',
									})
								}}
								className="flex flex-wrap items-center gap-2"
							>
								<input
									type="text"
									value={acct}
									onChange={(event) => setAcct(event.target.value)}
									placeholder={t`@user@mastodon.social`}
									className="border-line bg-page text-ink-strong h-control min-w-0 flex-1 rounded-[2px] border px-2.5 text-ui outline-none focus:border-accent"
								/>
								<Button
									type="submit"
									size="sm"
									tone="primary"
									isDisabled={followFetcher.state !== 'idle' || acct.trim() === ''}
								>
									<UserPlus aria-hidden size={14} />
									<Trans>跨站关注</Trans>
								</Button>
							</form>
						)}

						<FormError message={followError ?? unfollowError} />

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
														{target.status}
													</Tag>
												)}
												{isSelf && (
													<Button
														size="sm"
														tone="ghost"
														isDisabled={unfollowFetcher.state !== 'idle'}
														onPress={() => {
															void unfollowFetcher.submit(
																JSON.stringify({ actorUri: target.actorUri }),
																{
																	method: 'post',
																	action: `/ext/${EXT_ID}/unfollow`,
																	encType: 'application/json',
																},
															)
														}}
													>
														<Trash2 aria-hidden size={13} />
														<Trans>取关</Trans>
													</Button>
												)}
											</div>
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
					</>
				)}
			</Panel>
		</section>
	)
}

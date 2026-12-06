import { t as tm } from '@lingui/core/macro'
import { UserMinus, UserPlus } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useRouteLoaderData, useSearchParams } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import { FormError, Panel, SectionLabel, Tag } from '../../components/ui/display'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import { getForumJson } from '../../lib/query'
import type { loader as rootLoader } from '../../root'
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

/**
 * `user.profile.tabs`: displays Fediverse Actor URI, followers/following lists, and (for the
 * profile owner) remote follow/unfollow controls.
 */
export function FediverseTab({ profile }: SlotProps['user.profile.tabs']) {
	const { t, i18n } = useLingui()
	const [searchParams] = useSearchParams()
	const inSettings = searchParams.get('tab') === 'settings'
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const isSelf = viewer?.id === profile.user.id
	const queryClient = useQueryClient()
	const [acct, setAcct] = useState('')
	const [unfollowingUri, setUnfollowingUri] = useState<string | null>(null)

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
			const res = await fetch(`/api/forum/ext/${EXT_ID}/follow`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ acct: handleAcct }),
			})
			if (!res.ok) {
				const body: unknown = await res.json().catch(() => null)
				throw new Error(apiErrorTextOfBody(i18n, body) ?? tm(i18n)`操作失败，请重试`)
			}
		},
		onSuccess: () => {
			setAcct('')
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'status', profile.user.handle] })
		},
	})

	const unfollowMutation = useMutation({
		mutationFn: async (actorUri: string) => {
			const res = await fetch(`/api/forum/ext/${EXT_ID}/unfollow`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ actorUri }),
			})
			if (!res.ok) {
				const body: unknown = await res.json().catch(() => null)
				throw new Error(apiErrorTextOfBody(i18n, body) ?? tm(i18n)`操作失败，请重试`)
			}
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'status', profile.user.handle] })
		},
		onSettled: () => setUnfollowingUri(null),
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
					<FormError message={followError ?? unfollowError} />
					{status.following.length > 0 && (
						<div className="border-line-soft border-t pt-2.5">
							<div className="label mb-1.5">
								<Trans>已关注的远程账号</Trans>
							</div>
							<ul className="divide-y divide-line-soft text-meta">
								{status.following.map((target) => {
									const busy = unfollowMutation.isPending && unfollowingUri === target.actorUri
									return (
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
													isPending={busy}
													isDisabled={unfollowMutation.isPending && !busy}
													onPress={() => {
														setUnfollowingUri(target.actorUri)
														unfollowMutation.mutate(target.actorUri)
													}}
												>
													<UserMinus aria-hidden />
													<Trans>取关</Trans>
												</Button>
											</div>
										</li>
									)
								})}
							</ul>
						</div>
					)}
				</Panel>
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

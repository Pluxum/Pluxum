import { isRecord, type CategoryDto, type UserDto, type UserProfileDto } from '@pluxum/domain'
import { BellRing, UserCheck, UserPlus } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouteLoaderData } from 'react-router'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import { FormError, Panel, SectionLabel } from '../../components/ui/display'
import { useExtAction } from '../../lib/ext-action'
import { getForumJson, postExtJson } from '../../lib/query'
import type { loader as rootLoader } from '../../root'

const EXT_ID = 'forum-follows'
const SETTINGS_QUERY = [EXT_ID, 'settings'] as const

type Summary = Readonly<{ followers: number; following: number; followed: boolean }>
type FollowState = Readonly<{ id: string; followed: boolean; followers: number }>

const isCount = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** The plugin's data on a user. It crosses the API untyped, so its shape is checked here. */
function summaryOf(value: unknown): Summary | null {
	if (typeof value !== 'object' || value === null) return null
	if (!('followers' in value && 'following' in value && 'followed' in value)) return null
	const { followers, following, followed } = value
	return isCount(followers) && isCount(following) && typeof followed === 'boolean'
		? { followers, following, followed }
		: null
}

function stateOf(value: unknown): FollowState | null {
	if (typeof value !== 'object' || value === null) return null
	if (!('id' in value && 'followed' in value && 'followers' in value)) return null
	const { id, followed, followers } = value
	return typeof id === 'string' && typeof followed === 'boolean' && isCount(followers)
		? { id, followed, followers }
		: null
}

/**
 * Following one person or category: what is shown is the saved state, then the answer of the last
 * request (a hover card keeps its data, so the page reloading behind it is not enough), then,
 * while a request is on its way, the state it asks for.
 */
function useFollow(kind: 'user' | 'category', id: string, saved: FollowState | null) {
	const action = useExtAction(EXT_ID)
	const answered = action.data?.ok === true ? stateOf(action.data.value) : null
	let shown = answered !== null && answered.id === id ? answered : saved
	const pending: unknown = action.json
	const asked = isRecord(pending) && 'on' in pending ? pending.on === true : undefined
	if (shown !== null && asked !== undefined && asked !== shown.followed) {
		shown = {
			...shown,
			followed: asked,
			followers: Math.max(0, shown.followers + (asked ? 1 : -1)),
		}
	}
	const toggle = (on: boolean) => action.submit('follow', { kind, id, on })
	return { shown, error: action.error, toggle }
}

function FollowButton({
	followed,
	onPress,
	label,
	unfollowLabel,
}: {
	followed: boolean
	onPress: () => void
	label: string
	/** Names the undo, e.g. 取消关注; a separate message because words cannot be glued per language. */
	unfollowLabel: string
}) {
	const { t } = useLingui()
	return (
		<Button
			tone={followed ? 'secondary' : 'primary'}
			size="sm"
			aria-pressed={followed}
			{...{ title: followed ? unfollowLabel : label }}
			onPress={onPress}
		>
			{followed ? <UserCheck aria-hidden /> : <UserPlus aria-hidden />}
			{followed ? t`已关注` : label}
		</Button>
	)
}

/** `user.header`: how many people a member follows and has as followers, and the follow button. */
export function UserFollow({ user, compact }: { user: UserDto; compact: boolean }) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const summary = summaryOf(user.ext?.[EXT_ID])
	const { shown, error, toggle } = useFollow(
		'user',
		user.id,
		summary === null ? null : { id: user.id, ...summary },
	)
	if (summary === null || shown === null) return null
	const canFollow = viewer?.user != null && viewer.user.id !== user.id
	const followers = shown.followers
	return (
		<div className="text-ink-weak flex flex-wrap items-center gap-x-3 gap-y-2 text-meta">
			<span className="tabular-nums">
				<span className="text-ink-strong font-bold">{summary.following}</span>{' '}
				<Trans context="count of people one follows">关注</Trans>
			</span>
			<span className="tabular-nums">
				<Trans>
					<span className="text-ink-strong font-bold">{followers}</span> 粉丝
				</Trans>
			</span>
			{canFollow && (
				<span className={compact ? 'ml-auto' : ''}>
					<FollowButton
						followed={shown.followed}
						label={t({ message: '关注', context: 'verb' })}
						unfollowLabel={t`取消关注`}
						onPress={() => toggle(!shown.followed)}
					/>
				</span>
			)}
			{error !== undefined && (
				<span role="alert" className="text-danger basis-full">
					{error}
				</span>
			)}
		</div>
	)
}

/** `category.header`: follow a category, so its new threads come up in 「关注」. */
export function CategoryFollow({ category }: { category: CategoryDto }) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	// Without its state the button is left out; the category page works as before.
	const loaded = useQuery({
		queryKey: [EXT_ID, 'state', 'category', category.id],
		queryFn: async ({ signal }) =>
			stateOf(
				await getForumJson(
					`/ext/${EXT_ID}/state?kind=category&id=${encodeURIComponent(category.id)}`,
					signal,
				),
			),
	})
	const saved = loaded.data?.id === category.id ? loaded.data : null
	const { shown, error, toggle } = useFollow('category', category.id, saved)
	if (shown === null) return null
	const signedIn = viewer?.user != null
	if (!signedIn && shown.followers === 0) return null
	const followers = shown.followers
	return (
		<div className="text-ink-weak flex flex-wrap items-center gap-3 text-meta">
			{signedIn && (
				<FollowButton
					followed={shown.followed}
					label={t`关注版块`}
					unfollowLabel={t`取消关注版块`}
					onPress={() => toggle(!shown.followed)}
				/>
			)}
			{shown.followers > 0 && <span className="tabular-nums">{t`${followers} 人关注`}</span>}
			{error !== undefined && (
				<span role="alert" className="text-danger">
					{error}
				</span>
			)}
		</div>
	)
}

const notifyOf = (body: unknown): boolean | null =>
	isRecord(body) && typeof body.notify === 'boolean' ? body.notify : null

/** `user.profile.tabs` (own profile only): whether gaining a follower sends a notice. */
export function FollowSettings({ profile }: { profile: UserProfileDto }) {
	const { i18n } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const isSelf = viewer?.user?.id === profile.user.id
	const queryClient = useQueryClient()
	const loaded = useQuery({
		queryKey: SETTINGS_QUERY,
		queryFn: async ({ signal }) => {
			const notify = notifyOf(await getForumJson(`/ext/${EXT_ID}/settings`, signal))
			if (notify === null) throw new Error(tm(i18n)`操作失败，请重试`)
			return notify
		},
		enabled: isSelf,
	})
	const preference = useMutation({
		mutationFn: async (next: boolean) => {
			const notify = notifyOf(await postExtJson(EXT_ID, 'preference', { notify: next }, { i18n }))
			if (notify === null) throw new Error(tm(i18n)`操作失败，请重试`)
			return notify
		},
		onSuccess: (next) => queryClient.setQueryData(SETTINGS_QUERY, next),
	})
	const notify = loaded.data
	const busy = preference.isPending
	const error = preference.error?.message

	if (!isSelf || notify === undefined) return null
	const toggle = (next: boolean) => preference.mutate(next)

	return (
		<section aria-labelledby="follow-settings-heading">
			<SectionLabel>
				<span id="follow-settings-heading">
					<Trans>关注提醒</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-3 px-4 py-3">
				<FormError message={error} />
				<label className="flex cursor-pointer items-center gap-2.5">
					<input
						type="checkbox"
						className="accent-accent size-4"
						checked={notify}
						disabled={busy}
						onChange={(event) => toggle(event.currentTarget.checked)}
					/>
					<BellRing aria-hidden className="text-ink-weak size-4" />
					<span>
						<Trans>被关注时通知</Trans>
					</span>
				</label>
			</Panel>
		</section>
	)
}

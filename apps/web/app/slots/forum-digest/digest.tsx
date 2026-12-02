import { t as tm } from '@lingui/core/macro'
import { Flame, Mail, MessageSquare, Sparkles, X } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { StageLink } from '../../components/stage/stage'
import { IconButton } from '../../components/ui/button'
import { FormError, Panel, SectionLabel, Timestamp } from '../../components/ui/display'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import { getForumJson } from '../../lib/query'
import type { loader as rootLoader } from '../../root'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-digest'

type RecapData = Readonly<{
	show: boolean
	awaySince: string | null
	repliedThreads: Array<
		Readonly<{
			threadId: string
			threadRef: string
			title: string
			categorySlug: string
			newReplies: number
		}>
	>
	hotThreads: Array<
		Readonly<{
			threadId: string
			threadRef: string
			title: string
			categorySlug: string
			replyCount: number
		}>
	>
}>

type PrefsData = Readonly<{
	weeklyEnabled: boolean
	mailAvailable: boolean
}>

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function parseRecap(raw: unknown): RecapData | null {
	if (!record(raw) || typeof raw.show !== 'boolean') return null
	const awaySince = typeof raw.awaySince === 'string' ? raw.awaySince : null
	const repliedThreads = Array.isArray(raw.repliedThreads)
		? raw.repliedThreads.flatMap((entry: unknown) =>
				record(entry) &&
				typeof entry.threadId === 'string' &&
				typeof entry.threadRef === 'string' &&
				typeof entry.title === 'string' &&
				typeof entry.categorySlug === 'string' &&
				typeof entry.newReplies === 'number'
					? [
							{
								threadId: entry.threadId,
								threadRef: entry.threadRef,
								title: entry.title,
								categorySlug: entry.categorySlug,
								newReplies: entry.newReplies,
							},
						]
					: [],
			)
		: []
	const hotThreads = Array.isArray(raw.hotThreads)
		? raw.hotThreads.flatMap((entry: unknown) =>
				record(entry) &&
				typeof entry.threadId === 'string' &&
				typeof entry.threadRef === 'string' &&
				typeof entry.title === 'string' &&
				typeof entry.categorySlug === 'string' &&
				typeof entry.replyCount === 'number'
					? [
							{
								threadId: entry.threadId,
								threadRef: entry.threadRef,
								title: entry.title,
								categorySlug: entry.categorySlug,
								replyCount: entry.replyCount,
							},
						]
					: [],
			)
		: []
	return { show: raw.show, awaySince, repliedThreads, hotThreads }
}

function parsePrefs(raw: unknown): PrefsData | null {
	if (
		!record(raw) ||
		typeof raw.weeklyEnabled !== 'boolean' ||
		typeof raw.mailAvailable !== 'boolean'
	) {
		return null
	}
	return { weeklyEnabled: raw.weeklyEnabled, mailAvailable: raw.mailAvailable }
}

/** `home.banner`: "你离开期间" away recap card for returning signed-in members. */
export function AwayRecapBanner(_props: SlotProps['home.banner']) {
	const { t, i18n } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const queryClient = useQueryClient()

	useEffect(() => {
		if (viewer === null) return
		const key = 'pluxum_digest_touched'
		try {
			if (window.sessionStorage.getItem(key) === viewer.id) return
			window.sessionStorage.setItem(key, viewer.id)
		} catch {
			// Ignore sessionStorage restrictions.
		}
		void fetch(`/api/forum/ext/${EXT_ID}/touch`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify({}),
		})
			.then(() => queryClient.invalidateQueries({ queryKey: [EXT_ID, 'recap', viewer.id] }))
			.catch(() => undefined)
	}, [viewer, queryClient])

	const recapQuery = useQuery({
		queryKey: [EXT_ID, 'recap', viewer?.id ?? 'guest'],
		enabled: viewer !== null,
		queryFn: async ({ signal }) => parseRecap(await getForumJson(`/ext/${EXT_ID}/recap`, signal)),
	})

	const dismissMutation = useMutation({
		mutationFn: async () => {
			const res = await fetch(`/api/forum/ext/${EXT_ID}/dismiss`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({}),
			})
			if (!res.ok) {
				const body: unknown = await res.json().catch(() => null)
				throw new Error(apiErrorTextOfBody(i18n, body) ?? tm(i18n)`操作失败，请重试`)
			}
		},
		onSuccess: () => {
			if (viewer) {
				queryClient.setQueryData([EXT_ID, 'recap', viewer.id], {
					show: false,
					awaySince: null,
					repliedThreads: [],
					hotThreads: [],
				})
			}
		},
	})

	const data = recapQuery.data
	if (viewer === null || !data || !data.show) return null
	const bothColumns = data.repliedThreads.length > 0 && data.hotThreads.length > 0

	return (
		<Panel className="animate-notice-in border-l-accent mb-4 flex flex-col gap-3 border-l-2 p-4">
			<div className="flex items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<Sparkles aria-hidden size={15} className="text-accent shrink-0" />
					<span className="text-ink-strong font-bold">
						<Trans>你离开期间的新动态</Trans>
					</span>
					{data.awaySince && (
						<span className="text-ink-weak text-meta">
							<Trans>自</Trans> <Timestamp iso={data.awaySince} />
						</span>
					)}
				</div>
				<IconButton
					label={t`收起`}
					size="sm"
					isPending={dismissMutation.isPending}
					onPress={() => dismissMutation.mutate()}
				>
					<X aria-hidden />
				</IconButton>
			</div>

			<FormError
				message={dismissMutation.error instanceof Error ? dismissMutation.error.message : undefined}
			/>

			<div className={bothColumns ? 'grid gap-3 md:grid-cols-2' : 'flex flex-col gap-3'}>
				{data.repliedThreads.length > 0 && (
					<div className="flex flex-col gap-1.5">
						<p className="text-ink-weak flex items-center gap-1 text-meta font-bold">
							<MessageSquare aria-hidden size={12} />
							<Trans>与你相关的新回复</Trans>
						</p>
						<ul className="flex flex-col gap-1 text-ui">
							{data.repliedThreads.map((item) => (
								<li key={item.threadId} className="flex items-center justify-between gap-2">
									<StageLink
										to={`/c/${item.categorySlug}/t/${item.threadRef}`}
										className="text-ink-strong truncate hover:underline"
									>
										{item.title || t`动态`}
									</StageLink>
									<span className="text-ink-weak shrink-0 text-meta tabular-nums">
										+{item.newReplies}
									</span>
								</li>
							))}
						</ul>
					</div>
				)}
				{data.hotThreads.length > 0 && (
					<div className="flex flex-col gap-1.5">
						<p className="text-ink-weak flex items-center gap-1 text-meta font-bold">
							<Flame aria-hidden size={12} />
							<Trans>错过的高热话题</Trans>
						</p>
						<ul className="flex flex-col gap-1 text-ui">
							{data.hotThreads.map((item) => (
								<li key={item.threadId} className="flex items-center justify-between gap-2">
									<StageLink
										to={`/c/${item.categorySlug}/t/${item.threadRef}`}
										className="text-ink-strong truncate hover:underline"
									>
										{item.title || t`动态`}
									</StageLink>
									<span className="text-ink-weak shrink-0 text-meta tabular-nums">
										{t`${item.replyCount} 回复`}
									</span>
								</li>
							))}
						</ul>
					</div>
				)}
			</div>
		</Panel>
	)
}

/** `user.profile.tabs` (own profile): weekly email digest toggle. */
export function DigestSettings({ profile }: SlotProps['user.profile.tabs']) {
	const { i18n } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const isSelf = viewer?.user?.id === profile.user.id
	const queryClient = useQueryClient()

	const prefsQuery = useQuery({
		queryKey: [EXT_ID, 'preferences'],
		enabled: isSelf,
		queryFn: async ({ signal }) =>
			parsePrefs(await getForumJson(`/ext/${EXT_ID}/preferences`, signal)),
	})

	const toggleMutation = useMutation({
		mutationFn: async (weeklyEnabled: boolean) => {
			const res = await fetch(`/api/forum/ext/${EXT_ID}/set-preferences`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ weeklyEnabled }),
			})
			const body: unknown = await res.json().catch(() => null)
			if (!res.ok) {
				throw new Error(apiErrorTextOfBody(i18n, body) ?? tm(i18n)`操作失败，请重试`)
			}
			const parsed = parsePrefs(body)
			if (!parsed) throw new Error(tm(i18n)`操作失败，请重试`)
			return parsed
		},
		onSuccess: (next) => {
			queryClient.setQueryData([EXT_ID, 'preferences'], next)
		},
	})

	const prefs = prefsQuery.data
	if (!isSelf || !prefs || !prefs.mailAvailable) return null

	return (
		<section aria-labelledby="digest-settings-heading">
			<SectionLabel>
				<span id="digest-settings-heading">
					<Trans>每周摘要邮件</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-3 px-4 py-3">
				<FormError
					message={toggleMutation.error instanceof Error ? toggleMutation.error.message : undefined}
				/>
				<label className="flex cursor-pointer items-center gap-2.5">
					<input
						type="checkbox"
						className="accent-accent size-4"
						checked={prefs.weeklyEnabled}
						disabled={toggleMutation.isPending}
						onChange={(event) => toggleMutation.mutate(event.currentTarget.checked)}
					/>
					<Mail aria-hidden className="text-ink-weak size-4 shrink-0" />
					<span>
						<Trans>每周自动汇总论坛高热话题发送到你的绑定邮箱</Trans>
					</span>
				</label>
			</Panel>
		</section>
	)
}

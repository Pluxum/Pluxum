import {
	isLocalizedMap,
	isRecord,
	isUnverified,
	localizedCategory,
	type CategoryI18n,
	type UserDto,
	type UserProfileDto,
} from '@pluxum/domain'
import { t as tm } from '@lingui/core/macro'
import { MailX, X } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { useMeta, UserAvatar, useViewer } from '@pluxum/sdk/web'
import {
	Button,
	IconButton,
	FormError,
	Panel,
	SectionLabel,
	StageLink,
	Timestamp,
	getForumJson,
	postExtJson,
} from '@pluxum/ui'

const EXT_ID = 'forum-digest'

type RecapItem = Readonly<{
	threadId: string
	threadRef: string
	title: string
	category: Readonly<{ slug: string; name: string; i18n?: CategoryI18n }>
	newReplies: number
	directReplies: number
	firstFloor: number
	speaker: UserDto
	excerpt: string
}>

type RecapData = Readonly<{
	awaySince: string | null
	involved: readonly RecapItem[]
	highlights: readonly RecapItem[]
}>

type PrefsData = Readonly<{
	weeklyEnabled: boolean
	mailAvailable: boolean
}>

function parseItem(raw: unknown): RecapItem[] {
	if (!isRecord(raw) || !isRecord(raw.category) || !isRecord(raw.speaker)) return []
	const { threadId, threadRef, title, newReplies, directReplies, firstFloor, excerpt } = raw
	const { slug, name, i18n } = raw.category
	const { id, handle, displayName, ext } = raw.speaker
	if (
		typeof threadId !== 'string' ||
		typeof threadRef !== 'string' ||
		typeof title !== 'string' ||
		typeof newReplies !== 'number' ||
		typeof directReplies !== 'number' ||
		typeof firstFloor !== 'number' ||
		typeof excerpt !== 'string' ||
		typeof slug !== 'string' ||
		typeof name !== 'string' ||
		typeof id !== 'string' ||
		typeof handle !== 'string' ||
		typeof displayName !== 'string'
	) {
		return []
	}
	return [
		{
			threadId,
			threadRef,
			title,
			category: { slug, name, ...(isLocalizedMap(i18n) ? { i18n } : {}) },
			newReplies,
			directReplies,
			firstFloor,
			speaker: { id, handle, displayName, ...(isRecord(ext) ? { ext } : {}) },
			excerpt,
		},
	]
}

function itemsOf(raw: unknown): RecapItem[] {
	return Array.isArray(raw) ? raw.flatMap(parseItem) : []
}

function parseRecap(raw: unknown): RecapData | null {
	if (!isRecord(raw)) return null
	return {
		awaySince: typeof raw.awaySince === 'string' ? raw.awaySince : null,
		involved: itemsOf(raw.involved),
		highlights: itemsOf(raw.highlights),
	}
}

function parsePrefs(raw: unknown): PrefsData | null {
	if (
		!isRecord(raw) ||
		typeof raw.weeklyEnabled !== 'boolean' ||
		typeof raw.mailAvailable !== 'boolean'
	) {
		return null
	}
	return { weeklyEnabled: raw.weeklyEnabled, mailAvailable: raw.mailAvailable }
}

const recapKey = (viewerId: string) => [EXT_ID, 'recap', viewerId]

const SEEN_KEY = 'pluxum_digest_seen'
/** How often a browser says that its member is here; absences are counted in days. */
const REPORT_EVERY = 30 * 60_000
/** The latest report of this page, for browsers that refuse storage: `<member>:<epoch ms>`. */
let lastReport = ''

/** Claims the next report for this tab; false while the last one, by any tab, is recent. */
function claimReport(viewerId: string): boolean {
	let latest = lastReport
	try {
		latest = window.localStorage.getItem(SEEN_KEY) ?? latest
	} catch {
		// No storage: this page's own report counts.
	}
	const [member, at] = latest.split(':')
	const age = Date.now() - Number(at)
	if (member === viewerId && age >= 0 && age < REPORT_EVERY) return false
	storeReport(`${viewerId}:${Date.now()}`)
	return true
}

function storeReport(value: string) {
	lastReport = value
	try {
		window.localStorage.setItem(SEEN_KEY, value)
	} catch {
		// No storage: `lastReport` holds it.
	}
}

/**
 * `shell.notice`, drawing nothing: tells the server that the member is here, on any page. It
 * reports when they open or change a page and when they come back to a tab they left open, so an
 * old tab does not make a daily visitor look absent.
 */
export function PresenceReport(_props: object) {
	const viewerId = useViewer()?.user?.id
	const { pathname } = useLocation()
	const queryClient = useQueryClient()

	useEffect(() => {
		if (viewerId === undefined) return undefined
		const report = () => {
			if (document.visibilityState !== 'visible' || !claimReport(viewerId)) return
			void postExtJson(EXT_ID, 'touch', {})
				.then((body) =>
					isRecord(body) && body.opened === true
						? queryClient.invalidateQueries({ queryKey: recapKey(viewerId) })
						: undefined,
				)
				// The next page tries again.
				.catch(() => storeReport(''))
		}
		report()
		document.addEventListener('visibilitychange', report)
		return () => document.removeEventListener('visibilitychange', report)
		// oxlint-disable-next-line react/exhaustive-effect-dependencies -- a page change is a sign of the member too.
	}, [viewerId, pathname, queryClient])

	return null
}

/** One thread: who said what on the left, how much is new and where on the right. */
function RecapRow({ item }: { item: RecapItem }) {
	const { t, i18n } = useLingui()
	const { directReplies, newReplies, firstFloor, speaker, excerpt, category } = item
	const name = speaker.displayName
	const floor = firstFloor > 1 ? `?floor=${firstFloor}#post-${firstFloor}` : ''
	return (
		<li className="hover:bg-hover active:bg-pressed relative flex items-center gap-3 px-4 py-2.5 transition-colors">
			<UserAvatar user={speaker} />
			<div className="min-w-0 flex-1">
				{/* The link's box covers the row, so the whole row is clickable. */}
				<StageLink
					to={`/c/${category.slug}/t/${item.threadRef}${floor}`}
					title={item.title}
					className="text-ink-strong text-ui block truncate font-bold after:absolute after:inset-0"
				>
					{item.title || t`动态`}
				</StageLink>
				<p className="text-ink-weak text-meta truncate">
					{excerpt === '' ? name : t`${name}：${excerpt}`}
				</p>
			</div>
			<div className="text-meta flex max-w-28 shrink-0 flex-col items-end tabular-nums">
				<span className={directReplies > 0 ? 'text-accent font-bold' : 'text-ink'}>
					{directReplies > 0
						? t`${directReplies} 条回复你`
						: newReplies > 0
							? t`${newReplies} 条新回复`
							: t`新话题`}
				</span>
				<span className="text-ink-faint max-w-full truncate">
					{localizedCategory(category, i18n.locale).name}
				</span>
			</div>
		</li>
	)
}

function RecapSection({ label, items }: { label: ReactNode; items: readonly RecapItem[] }) {
	if (items.length === 0) return null
	return (
		<section className="min-w-0">
			<h3 className="text-ink-weak text-meta px-4 pt-2.5 pb-1 font-bold">{label}</h3>
			<ul className="pb-1.5">
				{items.map((item) => (
					<RecapRow key={item.threadId} item={item} />
				))}
			</ul>
		</section>
	)
}

/**
 * `home.banner`: "你离开期间", for a member back after some days. Threads they take part in come
 * first, then ones worth a look; a wide feed shows the two side by side. What they read leaves the
 * card, and the card leaves with its last thread, when closed, or a day after the return.
 */
export function AwayRecapBanner(_props: object) {
	const { t, i18n } = useLingui()
	const viewerId = useViewer()?.user?.id
	const queryClient = useQueryClient()

	const { data } = useQuery({
		queryKey: recapKey(viewerId ?? 'guest'),
		enabled: viewerId !== undefined,
		// Coming back from a thread, the card must know that it was read.
		staleTime: 0,
		queryFn: async ({ signal }) => parseRecap(await getForumJson(`/ext/${EXT_ID}/recap`, signal)),
	})

	const dismissMutation = useMutation({
		mutationFn: async () => {
			await postExtJson(EXT_ID, 'dismiss', {}, { i18n })
		},
		onSuccess: () => {
			if (viewerId === undefined) return
			const closed: RecapData = { awaySince: null, involved: [], highlights: [] }
			queryClient.setQueryData(recapKey(viewerId), closed)
		},
	})

	if (viewerId === undefined || !data || data.awaySince === null) return null
	const { awaySince, involved, highlights } = data
	if (involved.length + highlights.length === 0) return null
	const both = involved.length > 0 && highlights.length > 0

	return (
		<Panel as="section" className="animate-notice-in @container/recap mb-4">
			<div className="border-line-soft flex items-center gap-3 border-b py-2 pr-2 pl-4">
				<h2 className="text-ink-strong text-title font-bold">
					<Trans>你离开期间</Trans>
				</h2>
				<span className="text-ink-faint text-meta min-w-0 flex-1 truncate">
					<Trans>
						上次来访 <Timestamp iso={awaySince} />
					</Trans>
				</span>
				<IconButton
					label={t`关闭`}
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
			<div
				className={
					both
						? 'divide-line-soft divide-y @2xl/recap:grid @2xl/recap:grid-cols-2 @2xl/recap:divide-x @2xl/recap:divide-y-0'
						: undefined
				}
			>
				<RecapSection label={<Trans>你参与的话题</Trans>} items={involved} />
				<RecapSection label={<Trans>值得一看</Trans>} items={highlights} />
			</div>
		</Panel>
	)
}

/** `user.profile.tabs` (own profile): the digest email's switch. */
export function DigestSettings({ profile }: { profile: UserProfileDto }) {
	const { i18n } = useLingui()
	const meta = useMeta()
	const viewer = meta?.viewer
	const isSelf = viewer?.user?.id === profile.user.id
	const unverified = isUnverified(meta)
	const queryClient = useQueryClient()

	const prefsQuery = useQuery({
		queryKey: [EXT_ID, 'preferences'],
		enabled: isSelf,
		queryFn: async ({ signal }) =>
			parsePrefs(await getForumJson(`/ext/${EXT_ID}/preferences`, signal)),
	})

	const toggleMutation = useMutation({
		mutationFn: async (weeklyEnabled: boolean) => {
			const body = await postExtJson(EXT_ID, 'set-preferences', { weeklyEnabled }, { i18n })
			const parsed = parsePrefs(body)
			if (!parsed) throw new Error(tm(i18n)`操作失败，请重试`)
			return parsed
		},
		onSuccess: (next) => {
			queryClient.setQueryData([EXT_ID, 'preferences'], next)
		},
	})

	const prefs = prefsQuery.data
	if (!isSelf) return null
	if (prefsQuery.isError) {
		return (
			<section aria-labelledby="digest-settings-heading">
				<SectionLabel>
					<span id="digest-settings-heading">
						<Trans>摘要邮件</Trans>
					</span>
				</SectionLabel>
				<Panel className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5">
					<FormError
						message={
							prefsQuery.error instanceof Error ? prefsQuery.error.message : tm(i18n)`加载失败`
						}
					/>
					<Button tone="secondary" size="sm" onPress={() => void prefsQuery.refetch()}>
						<Trans>重试</Trans>
					</Button>
				</Panel>
			</section>
		)
	}
	if (!prefs || !prefs.mailAvailable) return null

	return (
		<section aria-labelledby="digest-settings-heading">
			<SectionLabel>
				<span id="digest-settings-heading">
					<Trans>摘要邮件</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-2.5 px-4 py-2.5">
				<FormError
					message={toggleMutation.error instanceof Error ? toggleMutation.error.message : undefined}
				/>
				{unverified ? (
					<p className="text-ink-weak flex items-start gap-2">
						<MailX aria-hidden className="mt-0.5 size-4 shrink-0" />
						<span>
							<Trans>账号未验证邮箱，无法接收邮件。</Trans>
						</span>
					</p>
				) : (
					<label className="flex cursor-pointer items-center gap-2.5">
						<input
							type="checkbox"
							className="accent-accent size-4"
							checked={prefs.weeklyEnabled}
							disabled={toggleMutation.isPending}
							onChange={(event) => toggleMutation.mutate(event.currentTarget.checked)}
						/>
						<span>
							<Trans>一段时间没来时，把错过的内容发到邮箱</Trans>
						</span>
					</label>
				)}
			</Panel>
		</section>
	)
}

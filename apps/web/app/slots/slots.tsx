import type {
	CategoryDto,
	MetaDto,
	PostDto,
	ThreadDto,
	UiSlot,
	UserDto,
	UserProfileDto,
} from '@pluxum/domain'
import type { Extensions } from '@tiptap/core'
import {
	useCallback,
	useContext,
	useMemo,
	useState,
	type ComponentType,
	type ReactNode,
} from 'react'
import { useRouteLoaderData } from 'react-router'
import { useLingui } from '@lingui/react/macro'

import { type MenuItem } from '@pluxum/ui'
import type { loader as rootLoader } from '../root'
import { PluginErrorBoundary, WebHostContext } from '@pluxum/sdk/web'
import { webPluginSpec } from '../lib/web-plugins'
import { AccountSettings } from './forum-accounts/account-settings'
import { UnverifiedNotice } from './forum-accounts/unverified-notice'
import { AttachmentsFooter } from './forum-attachments/attachments'
import { AvatarEditor } from './forum-attachments/avatar'
import { MailSettings } from './forum-mail/mail-settings'
import { PushSettings } from './forum-push/push-settings'
import { MessageSettings, MessagesButton, MessageUserButton } from './forum-messages/messages'
import { UploadButton } from './forum-attachments/upload'
import { CategoryFollow, FollowSettings, UserFollow } from './forum-follows/follow'
import { ReportAction } from './forum-moderation/report-button'
import { UserBanManagement, UserBanTab } from './forum-moderation/user-ban-tab'
import { NotificationBell } from './forum-notifications/bell'
import { OutlineSidebar } from './forum-outline/outline'
import { MarkThreadRead } from './forum-reads/mark-read'
import { AcceptAction, AcceptedMark, SolutionPin, SolvedBadge } from './forum-solved/solved'
import { ForwardAction, QuoteCards, QuotedBySidebar } from './forum-quotes/quotes'
import { ProfileCollections, SaveAction } from './forum-collections/collections'
import { AddPollAction, PollBadge, PollFooter, PollToolbarButton } from './forum-polls/polls'
import { RevivalDivider, RevivedBadge } from './forum-revive/revive'
import { WeatherBadge, WeatherHeader, WeatherSummary } from './forum-weather/weather'
import { PresenceHeader, PresenceReporter } from './forum-presence/presence'
import {
	AnnotationFooter,
	AnnotationLayer,
	AnnotationToggle,
} from './forum-annotations/annotations'
import { ForkAction, ForkedFromBanner, ForkedToFooter } from './forum-forks/forks'
import { WikiAction, WikiBadge, WikiFooter } from './forum-wiki/wiki'
import { TrustBadge, TrustHeartbeat, TrustTab } from './forum-trust/trust'
import { AwayRecapBanner, DigestSettings } from './forum-digest/digest'
import { LiveAction, LiveBadge, LiveHeader, LiveToolbarToggle } from './forum-live/live'
import {
	CapsuleBadge,
	CapsuleFooter,
	ScheduleTab,
	ScheduleToolbarButton,
} from './forum-schedule/schedule'
import {
	AnonymousBadge,
	AnonymousRevealFooter,
	AnonymousToolbarToggle,
} from './forum-anonymous/anonymous'
import {
	AwardBountyAction,
	BountyBadge,
	BountyBanner,
	BountyToolbarButton,
	PointsBadge,
	PointsTab,
} from './forum-bounty/bounty'
import { FediverseTab } from './forum-activitypub/activitypub'
import {
	AgentsSettingsTab,
	BotBadge,
	SimilarThreadsHint,
	ThreadSummarySidebar,
	TranslateAction,
} from './forum-agents/agents'

/** Puts an uploaded file where the visitor is writing: an image in place, or a link. */
export type InsertAttachment = (
	item: Readonly<{ kind: 'image' | 'link'; text: string; href: string }>,
) => void

/** What each slot hands the components mounted in it. */
export type SlotProps = {
	'post.footer': { post: PostDto }
	/**
	 * Actions on a post live in its "…" menu, so an extension does not draw a button: it hands its
	 * menu items to `setMenuItems` (from an effect) and renders only what those items open, such
	 * as a dialog, or nothing.
	 */
	'post.actions': { post: PostDto; setMenuItems: (items: readonly MenuItem[]) => void }
	/** Above a floor on the thread page, between it and the one before (a divider, a notice). */
	'post.before': { post: PostDto; thread: ThreadDto }
	/**
	 * Below a top-level floor on the thread page, outside its card (an answer pinned under it).
	 * It sits in the list of floors, so a component that draws something draws an `<li>`.
	 */
	'post.after': { post: PostDto; thread: ThreadDto }
	/**
	 * Small tags beside a thread's pinned / locked markers, in lists and on its page; each tag
	 * takes `tagClassName`, which places it like those markers.
	 */
	'thread.badges': { thread: ThreadDto; tagClassName?: string }
	/**
	 * Beside a member's name, on their profile and in their hover card: counts and buttons.
	 * `compact` in the hover card, which has little room.
	 */
	'user.header': { user: UserDto; compact: boolean }
	'thread.sidebar': { thread: ThreadDto }
	/** Under a category's title: what extensions say about it or offer for it (follow, weather). */
	'category.header': { category: CategoryDto; compact?: boolean }
	/** Mounted while a thread is on screen; `atEnd` is true on its last page. Draws nothing, usually. */
	'thread.view': { thread: ThreadDto; atEnd: boolean }
	/** `opening` while writing a thread's opening post (a new topic or note), not a reply. */
	'composer.toolbar': {
		insert: InsertAttachment
		opening: boolean
		openingKind?: 'topic' | 'note'
	}
	'user.profile.tabs': { profile: UserProfileDto }
	'shell.actions': { meta: MetaDto | null }
	/** Above every page's content: a notice about the signed-in member; `className` places it. */
	'shell.notice': { meta: MetaDto | null; className?: string }
	/** In the staff's "管理账号" dialog on a member's profile (account-level actions such as a ban). */
	'user.manage': { profile: UserProfileDto }
	/** Once per page: an extension that turns links in posts into cards (it needs no props). */
	'post.embeds': { meta: MetaDto | null }
	/** Beside the home feed on wide screens, under the community panel (weather summary, hot topics). */
	'home.sidebar': object
	/** Above the home feed (e.g. "While you were away" recap). */
	'home.banner': object
	/** Beside a category's name in a list of categories: small, an icon or two (weather). */
	'category.badges': { categoryId: string }
	/** Inside a thread's header meta/status area (presence, live stream bar). */
	'thread.header': { thread: ThreadDto }
}

export type MountedSlot = Extract<UiSlot, keyof SlotProps>

type SlotComponents = { [S in MountedSlot]?: ComponentType<SlotProps[S]> }

/**
 * The slot components this build ships, by extension ID. They are compiled into the frontend;
 * whether one renders is decided at run time by `/meta`, which lists a slot only while the
 * extension plugin behind it is running. Adding an extension's UI means adding its folder here.
 */
const EXTENSIONS: Readonly<Record<string, SlotComponents>> = {
	'forum-follows': {
		'user.header': UserFollow,
		'category.header': CategoryFollow,
		'user.profile.tabs': FollowSettings,
	},
	'forum-solved': {
		'post.actions': AcceptAction,
		'post.footer': AcceptedMark,
		'post.after': SolutionPin,
		'thread.badges': SolvedBadge,
	},
	'forum-quotes': {
		'post.actions': ForwardAction,
		'thread.sidebar': QuotedBySidebar,
		'post.embeds': QuoteCards,
	},
	'forum-collections': { 'post.actions': SaveAction, 'user.profile.tabs': ProfileCollections },
	'forum-polls': {
		'post.footer': PollFooter,
		'composer.toolbar': PollToolbarButton,
		'post.actions': AddPollAction,
		'thread.badges': PollBadge,
	},
	'forum-revive': { 'thread.badges': RevivedBadge, 'post.before': RevivalDivider },
	'forum-weather': {
		'category.header': WeatherHeader,
		'category.badges': WeatherBadge,
		'home.sidebar': WeatherSummary,
	},
	'forum-attachments': {
		'post.footer': AttachmentsFooter,
		'composer.toolbar': UploadButton,
		'user.profile.tabs': AvatarEditor,
	},
	'forum-notifications': {
		'shell.actions': NotificationBell,
	},
	'forum-reads': { 'thread.view': MarkThreadRead },
	'forum-outline': { 'thread.sidebar': OutlineSidebar },
	'forum-moderation': {
		'post.actions': ReportAction,
		'user.profile.tabs': UserBanTab,
		'user.manage': UserBanManagement,
	},
	'forum-mail': { 'user.profile.tabs': MailSettings },
	'forum-push': { 'user.profile.tabs': PushSettings },
	'forum-messages': {
		'shell.actions': MessagesButton,
		'user.header': MessageUserButton,
		'user.profile.tabs': MessageSettings,
	},
	'forum-accounts': { 'user.profile.tabs': AccountSettings, 'shell.notice': UnverifiedNotice },
	'forum-presence': { 'thread.header': PresenceHeader, 'thread.view': PresenceReporter },
	'forum-annotations': {
		'thread.header': AnnotationToggle,
		'post.footer': AnnotationFooter,
		'thread.view': AnnotationLayer,
	},
	'forum-forks': {
		'post.actions': ForkAction,
		'post.before': ForkedFromBanner,
		'post.footer': ForkedToFooter,
	},
	'forum-wiki': {
		'post.actions': WikiAction,
		'thread.badges': WikiBadge,
		'post.footer': WikiFooter,
	},
	'forum-trust': {
		'user.header': TrustBadge,
		'thread.view': TrustHeartbeat,
		'user.profile.tabs': TrustTab,
	},
	'forum-digest': {
		'home.banner': AwayRecapBanner,
		'user.profile.tabs': DigestSettings,
	},
	'forum-live': {
		'thread.badges': LiveBadge,
		'thread.header': LiveHeader,
		'post.actions': LiveAction,
		'composer.toolbar': LiveToolbarToggle,
	},
	'forum-schedule': {
		'composer.toolbar': ScheduleToolbarButton,
		'thread.badges': CapsuleBadge,
		'post.footer': CapsuleFooter,
		'user.profile.tabs': ScheduleTab,
	},
	'forum-anonymous': {
		'composer.toolbar': AnonymousToolbarToggle,
		'thread.badges': AnonymousBadge,
		'post.footer': AnonymousRevealFooter,
	},
	'forum-bounty': {
		'composer.toolbar': BountyToolbarButton,
		'post.actions': AwardBountyAction,
		'thread.badges': BountyBadge,
		'post.after': BountyBanner,
		'user.header': PointsBadge,
		'user.profile.tabs': PointsTab,
	},
	'forum-activitypub': {
		'user.profile.tabs': FediverseTab,
	},
	'forum-agents': {
		'user.header': BotBadge,
		'user.profile.tabs': AgentsSettingsTab,
		'thread.sidebar': ThreadSummarySidebar,
		'post.actions': TranslateAction,
		'composer.toolbar': SimilarThreadsHint,
	},
}

/**
 * The editor extensions running plugins ask for, as a key and a loader for their Tiptap parts. A
 * plugin takes part while `/meta` lists it in `composer.editor` and its web entry has an `editor`
 * loader; that code is fetched together with the editor, so none of it reaches a page without a
 * text box.
 */
export function useComposerEditorExtensions(): Readonly<{
	key: string
	load: () => Promise<Extensions>
}> {
	const { i18n } = useLingui()
	const host = useContext(WebHostContext)
	const filled = useRouteLoaderData<typeof rootLoader>('root')?.meta?.uiSlots ?? []
	const ids = filled
		.filter((entry) => entry.slot === 'composer.editor' && webPluginSpec(entry.extId)?.editor)
		.map((entry) => entry.extId)
	const key = ids.join(',')
	return useMemo(
		() => ({
			key,
			load: async () => {
				const editorHost = await host.loadEditorHost()
				const loaded = await Promise.all(
					key
						.split(',')
						.filter(Boolean)
						.map(async (id) => {
							try {
								return (await webPluginSpec(id)?.editor?.())?.extensions(i18n, editorHost) ?? []
							} catch {
								// An extension that fails to load leaves the editor without it.
								return []
							}
						}),
				)
				return loaded.flat()
			},
		}),
		[key, i18n, host],
	)
}

const SLOT_ORDER: Partial<Record<MountedSlot, readonly string[]>> = {
	'post.footer': [
		'forum-attachments',
		'forum-polls',
		'forum-schedule',
		'forum-wiki',
		'forum-solved',
		'forum-forks',
		'forum-annotations',
		'forum-anonymous',
	],
	'post.actions': [
		'forum-quotes',
		'forum-collections',
		'forum-solved',
		'forum-bounty',
		'forum-forks',
		'forum-wiki',
		'forum-live',
		'forum-agents',
		'forum-moderation',
	],
	'thread.sidebar': ['forum-outline', 'forum-agents', 'forum-quotes'],
	'thread.header': ['forum-live', 'forum-presence', 'forum-annotations'],
	'category.header': ['forum-weather', 'forum-follows'],
	'home.sidebar': ['forum-weather', 'forum-tags'],
}

const SLOT_LAST: Partial<Record<MountedSlot, readonly string[]>> = {
	'post.footer': ['forum-reactions'],
}

const USER_HEADER_BADGE_EXTS = new Set(['forum-trust', 'forum-bounty', 'forum-agents'])

export type ProfileSection = 'status' | 'collections' | 'about' | 'settings'
export type SettingsSection = 'profile' | 'notifications' | 'security' | 'schedule' | 'developer'

const PROFILE_SECTIONS: Readonly<Record<ProfileSection, readonly string[]>> = {
	status: ['forum-moderation'],
	collections: ['forum-collections'],
	about: ['forum-trust', 'forum-bounty', 'forum-activitypub'],
	settings: [
		'forum-attachments',
		'forum-follows',
		'forum-mail',
		'forum-digest',
		'forum-push',
		'forum-messages',
		'forum-accounts',
		'forum-schedule',
		'forum-agents',
		'forum-activitypub',
	],
}

export const SETTINGS_SECTION_ORDER: readonly SettingsSection[] = [
	'profile',
	'notifications',
	'security',
	'schedule',
	'developer',
]

const SETTINGS_SECTIONS: Readonly<Record<SettingsSection, readonly string[]>> = {
	profile: ['forum-attachments'],
	notifications: ['forum-follows', 'forum-mail', 'forum-digest', 'forum-push', 'forum-messages'],
	security: ['forum-accounts'],
	schedule: ['forum-schedule'],
	developer: ['forum-agents', 'forum-activitypub'],
}

function slotRank(id: string, head?: readonly string[], tail?: readonly string[]): number {
	const h = head?.indexOf(id) ?? -1
	if (h >= 0) return h
	const t = tail?.indexOf(id) ?? -1
	if (t >= 0) return 10_000 + t
	return 5_000
}

const pluginSlotComponents = new Map<string, unknown>()

/**
 * A slot component from a plugin package's web entry, inside its own error boundary. Kept per
 * extension and slot so its identity is stable across renders. Static `EXTENSIONS` entries win
 * while a folder has not moved into its plugin package yet.
 */
function pluginSlotComponent<S extends MountedSlot>(
	extId: string,
	slot: S,
): ComponentType<SlotProps[S]> | undefined {
	const key = `${extId}:${slot}`
	let wrapped = pluginSlotComponents.get(key)
	if (wrapped === undefined) {
		const raw = webPluginSpec(extId)?.slots?.[slot]
		if (typeof raw !== 'function') return undefined
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the SDK's typed slot table states each slot's props
		const Inner = raw as ComponentType<SlotProps[S]>
		const Bounded = (props: SlotProps[S]) => (
			<PluginErrorBoundary pluginId={extId}>
				<Inner {...props} />
			</PluginErrorBoundary>
		)
		Bounded.displayName = `PluginSlot(${key})`
		wrapped = Bounded
		pluginSlotComponents.set(key, wrapped)
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stored under this extension and slot above
	return wrapped as ComponentType<SlotProps[S]>
}

/** The components running extensions put into a slot, in deterministic presentation order. */
function useFilled<S extends MountedSlot>(
	slot: S,
): Array<readonly [string, ComponentType<SlotProps[S]>]> {
	const filled = useRouteLoaderData<typeof rootLoader>('root')?.meta?.uiSlots ?? []
	const entries = filled.flatMap((entry) => {
		if (entry.slot !== slot) return []
		const Component = EXTENSIONS[entry.extId]?.[slot] ?? pluginSlotComponent(entry.extId, slot)
		// An extension newer than this build has no component here yet; skip it.
		return Component === undefined ? [] : [[entry.extId, Component] as const]
	})
	const head = SLOT_ORDER[slot]
	const tail = SLOT_LAST[slot]
	if (head === undefined && tail === undefined) return entries
	return entries.toSorted(([a], [b]) => slotRank(a, head, tail) - slotRank(b, head, tail))
}

/** Renders what running extensions put under a post; nothing when there is none. */
export function PostFooterSlots({
	post,
	only,
	exclude,
}: {
	post: PostDto
	only?: readonly string[]
	exclude?: readonly string[]
}) {
	return useFilled('post.footer')
		.filter(([extId]) => {
			if (only !== undefined && !only.includes(extId)) return false
			if (exclude !== undefined && exclude.includes(extId)) return false
			return true
		})
		.map(([extId, Component]) => <Component key={extId} post={post} />)
}

/**
 * The menu items running extensions add to a post's "…" menu, in `/meta` order, and the element
 * that mounts them (their dialogs). Render `slots` once inside the post.
 */
export function usePostMenuSlots(post: PostDto): { items: MenuItem[]; slots: ReactNode } {
	const filled = useFilled('post.actions')
	const [byExt, setByExt] = useState<Readonly<Record<string, readonly MenuItem[]>>>({})
	const setterFor = useCallback(
		(extId: string) => (items: readonly MenuItem[]) =>
			setByExt((current) => (current[extId] === items ? current : { ...current, [extId]: items })),
		[],
	)
	const items = filled.flatMap(([extId]) => byExt[extId] ?? [])
	const slots = filled.map(([extId, Component]) => (
		<SetterBound key={extId} extId={extId} setterFor={setterFor}>
			{(setMenuItems) => <Component post={post} setMenuItems={setMenuItems} />}
		</SetterBound>
	))
	return { items, slots }
}

/** Keeps one extension's setter stable across renders, so its effect does not loop. */
function SetterBound({
	extId,
	setterFor,
	children,
}: {
	extId: string
	setterFor: (extId: string) => (items: readonly MenuItem[]) => void
	children: (setMenuItems: (items: readonly MenuItem[]) => void) => ReactNode
}) {
	const [setMenuItems] = useState(() => setterFor(extId))
	return children(setMenuItems)
}

/** What running extensions put above a floor of a thread. */
export function PostBeforeSlots({ post, thread }: { post: PostDto; thread: ThreadDto }) {
	return useFilled('post.before').map(([extId, Component]) => (
		<Component key={extId} post={post} thread={thread} />
	))
}

/** What running extensions put below a floor of a thread. */
export function PostAfterSlots({ post, thread }: { post: PostDto; thread: ThreadDto }) {
	return useFilled('post.after').map(([extId, Component]) => (
		<Component key={extId} post={post} thread={thread} />
	))
}

/** Tags running extensions put beside a thread's own markers. */
export function ThreadBadgeSlots({
	thread,
	tagClassName,
}: {
	thread: ThreadDto
	tagClassName?: string
}) {
	return useFilled('thread.badges').map(([extId, Component]) => (
		<Component key={extId} thread={thread} tagClassName={tagClassName} />
	))
}

/** What running extensions put beside a member's name. */
export function UserHeaderSlots({
	user,
	compact = false,
	part = 'all',
}: {
	user: UserDto
	compact?: boolean
	/** The profile page puts the badges in its name row (`badges`) and the rest below (`rest`). */
	part?: 'all' | 'badges' | 'rest'
}) {
	const entries = useFilled('user.header')
	const badges = entries.filter(([extId]) => USER_HEADER_BADGE_EXTS.has(extId))
	const others = entries.filter(([extId]) => !USER_HEADER_BADGE_EXTS.has(extId))
	if (part === 'badges') {
		return badges.map(([extId, Component]) => (
			<Component key={extId} user={user} compact={compact} />
		))
	}
	return (
		<>
			{part === 'all' && badges.length > 0 && (
				<div
					className={
						compact
							? 'flex flex-wrap items-center gap-1.5 empty:hidden'
							: 'mt-2 flex flex-wrap items-center gap-1.5 empty:hidden'
					}
				>
					{badges.map(([extId, Component]) => (
						<Component key={extId} user={user} compact={compact} />
					))}
				</div>
			)}
			{others.length > 0 && (
				<div
					className={
						compact
							? 'mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden'
							: 'mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden'
					}
				>
					{others.map(([extId, Component]) => (
						<Component key={extId} user={user} compact={compact} />
					))}
				</div>
			)}
		</>
	)
}

/** What running extensions put under a category's title. */
export function CategoryHeaderSlots({
	category,
	compact = false,
}: {
	category: CategoryDto
	compact?: boolean
}) {
	return useFilled('category.header').map(([extId, Component]) => (
		<Component key={extId} category={category} compact={compact} />
	))
}

/** Buttons running extensions add to the composer's toolbar. */
export function ComposerToolbarSlots({
	insert,
	opening,
	openingKind,
}: {
	insert: InsertAttachment
	opening: boolean
	openingKind?: 'topic' | 'note'
}) {
	return useFilled('composer.toolbar').map(([extId, Component]) => (
		<Component key={extId} insert={insert} opening={opening} openingKind={openingKind} />
	))
}

/** Whether any running extension provides sections in the given profile group. */
export function useHasProfileSection(section: ProfileSection): boolean {
	const ids = PROFILE_SECTIONS[section]
	return useFilled('user.profile.tabs').some(([extId]) => ids.includes(extId))
}

/** Settings sub-sections available to the current viewer (`profile` accepts staff edits too; others are self-only). */
export function useAvailableSettingsSections(isSelf: boolean, canEdit: boolean): SettingsSection[] {
	const filledIds = new Set(useFilled('user.profile.tabs').map(([extId]) => extId))
	return SETTINGS_SECTION_ORDER.filter((sec) => {
		if (sec === 'profile') {
			if (!isSelf && !canEdit) return false
		} else if (!isSelf) {
			return false
		}
		return SETTINGS_SECTIONS[sec].some((extId) => filledIds.has(extId))
	})
}

/** Sections running extensions add to a user's profile page, optionally scoped to one section group. */
export function ProfileSlots({
	profile,
	section,
	settingsSection,
}: {
	profile: UserProfileDto
	section?: ProfileSection
	settingsSection?: SettingsSection
}) {
	const ids =
		section === undefined
			? undefined
			: section === 'settings' && settingsSection !== undefined
				? SETTINGS_SECTIONS[settingsSection]
				: PROFILE_SECTIONS[section]
	const entries = useFilled('user.profile.tabs').filter(
		([extId]) => ids === undefined || ids.includes(extId),
	)
	if (ids !== undefined) {
		entries.sort(([a], [b]) => ids.indexOf(a) - ids.indexOf(b))
	}
	return entries.map(([extId, Component]) => <Component key={extId} profile={profile} />)
}

/** Whether at least one running extension has a mounted component for `slot`. */
export function useHasFilledSlot(slot: MountedSlot): boolean {
	return useFilled(slot).length > 0
}

/** Sections running extensions add to a thread's sidebar. */
export function ThreadSidebarSlots({ thread }: { thread: ThreadDto }) {
	return useFilled('thread.sidebar').map(([extId, Component]) => (
		<Component key={`${extId}:${thread.id}`} thread={thread} />
	))
}

/** Actions running extensions add to the top shell bar. */
export function ShellSlots({ meta }: { meta: MetaDto | null }) {
	return useFilled('shell.actions').map(([extId, Component]) => (
		<Component key={extId} meta={meta} />
	))
}

/** Notices running extensions show above the page's content (an unconfirmed address). */
export function ShellNoticeSlots({
	meta,
	className,
}: {
	meta: MetaDto | null
	className?: string
}) {
	return useFilled('shell.notice').map(([extId, Component]) => (
		<Component key={extId} meta={meta} className={className} />
	))
}

/** What running extensions add to the staff's account-management dialog on a profile. */
export function UserManageSlots({ profile }: { profile: UserProfileDto }) {
	return useFilled('user.manage').map(([extId, Component]) => (
		<Component key={extId} profile={profile} />
	))
}

/** Things running extensions do while a thread is on screen (they usually draw nothing). */
export function ThreadViewSlots({ thread, atEnd }: { thread: ThreadDto; atEnd: boolean }) {
	return useFilled('thread.view').map(([extId, Component]) => (
		<Component key={`${extId}:${thread.id}`} thread={thread} atEnd={atEnd} />
	))
}

/** What running extensions do to the links inside posts (quote cards); mounted once per page. */
export function PostEmbedSlots({ meta }: { meta: MetaDto | null }) {
	return useFilled('post.embeds').map(([extId, Component]) => <Component key={extId} meta={meta} />)
}

/** What running extensions put beside the home feed (hot topics). */
export function HomeSidebarSlots() {
	return useFilled('home.sidebar').map(([extId, Component]) => <Component key={extId} />)
}

/** What running extensions put above the home feed ("While you were away"). */
export function HomeBannerSlots() {
	return useFilled('home.banner').map(([extId, Component]) => <Component key={extId} />)
}

/** What running extensions put beside a category's name in a list (weather). */
export function CategoryBadgeSlots({ categoryId }: { categoryId: string }) {
	return useFilled('category.badges').map(([extId, Component]) => (
		<Component key={extId} categoryId={categoryId} />
	))
}

/** What running extensions put in a thread's header bar (presence, live mode). */
export function ThreadHeaderSlots({ thread }: { thread: ThreadDto }) {
	return useFilled('thread.header').map(([extId, Component]) => (
		<Component key={`${extId}:${thread.id}`} thread={thread} />
	))
}

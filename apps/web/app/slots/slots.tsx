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
	Suspense,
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
import {
	PluginErrorBoundary,
	WebHostContext,
	type ReplaceableComponentProps,
} from '@pluxum/sdk/web'
import { Replaceable } from '../lib/replaceable'
import { webPluginSpec } from '../lib/web-plugins'

export type { InsertAttachment } from '@pluxum/sdk/web'
import type { InsertAttachment } from '@pluxum/sdk/web'

/** What each slot hands the components mounted in it. */
export type SlotProps = {
	'post.footer': { post: PostDto }
	/**
	 * One-press answers to a post: a like, an emoji with its count. They sit in a row in the floor's
	 * head, before its number, and in a note's card, so each draws one small button or a few, with no
	 * room of its own. Mark one nobody has used with `data-reaction-unused`: a floor shows it only
	 * while the pointer or the keyboard focus is on that floor (always on touch screens).
	 */
	'post.reactions': { post: PostDto }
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
	// The like stays beside the floor's number whatever other reactions there are.
	'post.reactions': ['forum-reactions'],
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

const KNOWN_PROFILE_EXTS = new Set(Object.values(PROFILE_SECTIONS).flat())

/** Whether an extension's profile section belongs in a group; installed plugins go to `about`. */
function inProfileSection(section: ProfileSection, extId: string): boolean {
	return (
		PROFILE_SECTIONS[section].includes(extId) ||
		(section === 'about' && !KNOWN_PROFILE_EXTS.has(extId))
	)
}

const SETTINGS_SECTION_ORDER: readonly SettingsSection[] = [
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

type CachedSlotComponent = Readonly<{
	raw: unknown
	wrapped: unknown
}>

const pluginSlotComponents = new Map<string, CachedSlotComponent>()

/** Clears cached plugin slot wrapper components (for tests). */
export function resetPluginSlotComponents(): void {
	pluginSlotComponents.clear()
}

/**
 * A slot component from a plugin package's web entry, inside its own error boundary and Suspense
 * boundary. Kept per extension and slot so its identity is stable across renders, and rebuilt when
 * the registered component changes.
 */
function pluginSlotComponent<S extends MountedSlot>(
	extId: string,
	slot: S,
): ComponentType<SlotProps[S]> | undefined {
	const key = `${extId}:${slot}`
	const raw = webPluginSpec(extId)?.slots?.[slot]
	if (typeof raw !== 'function') {
		pluginSlotComponents.delete(key)
		return undefined
	}
	const cached = pluginSlotComponents.get(key)
	if (cached?.raw === raw) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stored under this extension and slot below
		return cached.wrapped as ComponentType<SlotProps[S]>
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the SDK's typed slot table states each slot's props
	const Inner = raw as ComponentType<SlotProps[S]>
	const Bounded = (props: SlotProps[S]) => (
		<PluginErrorBoundary pluginId={extId}>
			<Suspense fallback={null}>
				<Inner {...props} />
			</Suspense>
		</PluginErrorBoundary>
	)
	Bounded.displayName = `PluginSlot(${key})`
	pluginSlotComponents.set(key, { raw, wrapped: Bounded })
	return Bounded
}

/** The components running extensions put into a slot, in deterministic presentation order. */
function useFilled<S extends MountedSlot>(
	slot: S,
): Array<readonly [string, ComponentType<SlotProps[S]>]> {
	const filled = useRouteLoaderData<typeof rootLoader>('root')?.meta?.uiSlots ?? []
	const entries = filled.flatMap((entry) => {
		if (entry.slot !== slot) return []
		const Component = pluginSlotComponent(entry.extId, slot)
		// An extension newer than this build has no component here yet; skip it.
		return Component === undefined ? [] : [[entry.extId, Component] as const]
	})
	const head = SLOT_ORDER[slot]
	const tail = SLOT_LAST[slot]
	if (head === undefined && tail === undefined) return entries
	return entries.toSorted(([a], [b]) => slotRank(a, head, tail) - slotRank(b, head, tail))
}

/** Renders what running extensions put under a post; nothing when there is none. */
export function PostFooterSlots({ post }: { post: PostDto }) {
	return useFilled('post.footer').map(([extId, Component]) => <Component key={extId} post={post} />)
}

/** Renders the reactions running extensions offer on a post, in a row; nothing when there is none. */
export function PostReactionSlots({ post }: { post: PostDto }) {
	return useFilled('post.reactions').map(([extId, Component]) => (
		<Component key={extId} post={post} />
	))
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
			setByExt((current) =>
				Object.hasOwn(current, extId) && current[extId] === items
					? current
					: { ...current, [extId]: items },
			),
		[],
	)
	const items = filled.flatMap(([extId]) =>
		Object.hasOwn(byExt, extId) ? (byExt[extId] ?? []) : [],
	)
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

function BuiltInComposerToolbar({
	insert,
	opening,
	openingKind,
}: ReplaceableComponentProps['Composer.Toolbar']) {
	return useFilled('composer.toolbar').map(([extId, Component]) => (
		<Component key={extId} insert={insert} opening={opening} openingKind={openingKind} />
	))
}

/**
 * Buttons running extensions add to the composer's toolbar. An extension may replace the whole
 * cluster (`Composer.Toolbar`), wrapping the built-in one it receives as `Default`.
 */
export const ComposerToolbarSlots = Replaceable('Composer.Toolbar', BuiltInComposerToolbar)

/** Whether any running extension provides sections in the given profile group. */
export function useHasProfileSection(section: ProfileSection): boolean {
	return useFilled('user.profile.tabs').some(([extId]) => inProfileSection(section, extId))
}

/** Settings sub-sections available to the current viewer (`profile` accepts staff edits too; others are self-only). */
export function useAvailableSettingsSections(isSelf: boolean, canEdit: boolean): SettingsSection[] {
	const filledIds = new Set(useFilled('user.profile.tabs').map(([extId]) => extId))
	return SETTINGS_SECTION_ORDER.filter((sec) => {
		if (sec === 'profile') {
			if (!isSelf && !canEdit) return false
			if (isSelf && canEdit) return true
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
	const filled = useFilled('user.profile.tabs')
	const settingsIds =
		section === 'settings' && settingsSection !== undefined
			? SETTINGS_SECTIONS[settingsSection]
			: undefined
	const entries =
		section === undefined
			? filled
			: filled
					.filter(([extId]) => settingsIds?.includes(extId) ?? inProfileSection(section, extId))
					.toSorted(([a], [b]) => {
						const order = settingsIds ?? PROFILE_SECTIONS[section]
						return slotRank(a, order) - slotRank(b, order)
					})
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

const THREAD_HEADER_META_IDS = new Set(['forum-presence'])
const THREAD_HEADER_ACTION_IDS = new Set(['forum-annotations'])

/**
 * What running extensions put in a thread's header area.
 * - `meta`: inline status items shown beside the reply count (presence)
 * - `actions`: compact toggle controls right-aligned on the meta row (annotations)
 * - `banners`: full-width bars rendered under the header (live mode and any unknown extension)
 * - `all`: every mounted `thread.header` extension in order
 */
export function ThreadHeaderSlots({
	thread,
	part = 'all',
}: {
	thread: ThreadDto
	part?: 'all' | 'meta' | 'actions' | 'banners'
}) {
	return useFilled('thread.header')
		.filter(([extId]) => {
			if (part === 'meta') return THREAD_HEADER_META_IDS.has(extId)
			if (part === 'actions') return THREAD_HEADER_ACTION_IDS.has(extId)
			if (part === 'banners') {
				return !THREAD_HEADER_META_IDS.has(extId) && !THREAD_HEADER_ACTION_IDS.has(extId)
			}
			return true
		})
		.map(([extId, Component]) => <Component key={`${extId}:${thread.id}`} thread={thread} />)
}

// What the host app hands frontend plugins: the viewer, the thread on screen, plugin actions and
// post shortcuts. Plugins call these hooks instead of importing app internals (which the
// isolation lint refuses). The host provides one bridge object for the whole page.
import type { I18n } from '@lingui/core'
import type { Extensions } from '@tiptap/core'
import type {
	CategoryDto,
	MetaDto,
	ThreadDetailDto,
	ThreadDto,
	UserDto,
	ViewerCategoryDto,
	ViewerDto,
} from '@pluxum/domain'
import {
	createContext,
	createElement,
	Fragment,
	useContext,
	type Context,
	type ReactNode,
} from 'react'

export type JsonPrimitive = string | number | boolean | null
export type JsonValue =
	| JsonPrimitive
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue | undefined }
export type JsonObject = { readonly [key: string]: JsonValue | undefined }

/** A plugin action submitted through the host, which reloads page data once it is done. */
export interface ExtActionState {
	readonly submit: (action: string, payload: JsonObject) => void
	readonly busy: boolean
	/** The localized error of the last submission, while idle. */
	readonly error: string | undefined
	readonly data: unknown
	readonly state: 'idle' | 'loading' | 'submitting'
	/** The payload on its way, for optimistic display; undefined while idle. */
	readonly json: unknown
}

export type ThreadOnScreen = Pick<ThreadDetailDto, 'thread' | 'can'>

/**
 * Shortcuts a plugin registers: the ones that act on the floor under the pointer (or holding the
 * focus), and the thread-level 「标为已读」 (`thread.markRead`).
 */
export type PostHotkey = 'post.like' | 'post.accept' | 'thread.markRead'

/** What a plugin action answers through the host's `ext/:extId/:action` route. */
export type ExtActionResult =
	| Readonly<{ ok: true; value: unknown }>
	| Readonly<{ ok: false; error: string }>

/** Puts an uploaded file where the visitor is writing: an image in place, or a link. */
export type InsertAttachment = (
	item: Readonly<{ kind: 'image' | 'link'; text: string; href: string }>,
) => void

export type ScheduleOptionMode = 'none' | 'scheduled' | 'capsule'

/**
 * The opening post's modifiers while a new topic is written (poll, bounty, live, schedule,
 * anonymous), shared so they can exclude each other. Outside the new-topic page `inProvider` is
 * false and every setter does nothing.
 */
export type ComposerOptionsState = Readonly<{
	inProvider: boolean
	scheduleMode: ScheduleOptionMode
	hasPoll: boolean
	hasBounty: boolean
	hasLive: boolean
	anonymous: boolean
	title: string
	setScheduleMode: (mode: ScheduleOptionMode) => void
	setHasPoll: (on: boolean) => void
	setHasBounty: (on: boolean) => void
	setHasLive: (on: boolean) => void
	setAnonymous: (on: boolean) => void
	setTitle: (title: string) => void
}>

/** What a plugin hands the host's thread list: only the props pages of plugins use. */
export interface ThreadListProps<T extends ThreadDto = ThreadDto> {
	readonly items: readonly T[]
	/** Where a thread opens: usually `useThreadHref()`'s result for the thread's `ref`. */
	readonly hrefOf: (thread: T) => string
	/** The thread open beside the list (`useOpenThreadRef()`), drawn as the current row. */
	readonly activeRef?: string
	readonly categoryOf?: (thread: T) => Pick<CategoryDto, 'slug' | 'name' | 'i18n'> | undefined
	/** Also shows the category on notes (a row's category is always shown). */
	readonly showNoteCategory?: boolean
	/** Which time a row shows: the last reply's (default) or the thread's start. */
	readonly time?: 'last' | 'created'
	/** What a row shows at its end (a button to take the thread out of a list the member owns). */
	readonly trailingActionOf?: (thread: T) => ReactNode
	readonly className?: string
}

/** The panes of a page that has a second column (`WebPluginPageSpec.aside`). */
export interface SidePanesProps {
	/** Names the column for assistive technology. */
	readonly label: string
	/** The column's content; null gives the page a single pane (a sign-in prompt, a wide table). */
	readonly aside: ReactNode | null
	/** Phones show one pane at a time: the column, or `children` while something is open. */
	readonly open: boolean
	/** The pane fills the window's height and scrolls inside itself (a conversation). */
	readonly fill?: boolean
	/** `children` get the pane's whole width and lay themselves out in it, not a centred column. */
	readonly full?: boolean
	readonly children: ReactNode
}

/** The host's rows of threads, as a component; plugin list pages render theirs through it. */
export type ThreadListComponent = <T extends ThreadDto>(props: ThreadListProps<T>) => ReactNode

/** Opens a thread beside the list on screen (or on its own page when none is open). */
export type ThreadHref = (threadRef: string, postRef?: string | number) => string

/** What the host's member avatar takes: the member and an optional size. */
export interface UserAvatarProps {
	readonly user: UserDto
	readonly size?: 'sm' | 'md' | 'lg' | 'xl'
}

/** A message of a conversation as the host's live connection delivers it. */
export interface MessagesLiveMessage {
	readonly id: string
	readonly seq: number
	readonly conversationId: string
	readonly author: Readonly<{ id: string; handle: string; displayName: string }>
	readonly body: string
	readonly createdAt: string
}

/** Whether the host's live message connection is up or retrying after an error. */
export type MessagesConnectionState = 'connected' | 'reconnecting'

/** A member's avatar as the host draws it (an uploaded picture, the default one, Ghost's art). */
export type UserAvatarComponent = (props: UserAvatarProps) => ReactNode

/** The thread, or one of its floors, that a quote card or the forward box shows. */
export interface QuotesPreviewTarget {
	readonly ref: string
	/** The floor linked to; null for the thread itself (or its opening post). */
	readonly floor: number | null
}

/** What the host's preview of a thread link has loaded: the words of the card. */
export interface QuotesPreviewCard {
	/** Null for a note: it has no title and is named by its author. */
	readonly title: string | null
	/** Null for the stream of notes. */
	readonly category: string | null
	readonly author: string
	readonly replies: number
	readonly excerpt: string
}

/** What the host's comment box takes from the forward dialog. */
export interface QuotesComposerProps {
	readonly name: string
	readonly label: string
	readonly hideLabel?: boolean
	readonly maxLength?: number
	readonly rows?: number
	readonly placeholder?: string
	readonly autoFocus?: boolean
}

/** What a `@`/`#`-style suggestion popup in the rich-text editor needs from the plugin. */
export interface SuggestionExtensionConfig<T> {
	/** The Tiptap extension's name; unique among the editor's extensions. */
	readonly name: string
	/** The character that opens the popup. */
	readonly char: string
	/** Matches the character right before `char` that suppresses the popup (an email, a URL). */
	readonly disallowBefore: RegExp
	readonly ariaLabel: (i18n: I18n) => string
	/** Shown while the list is empty or loading; without it the popup hides while empty. */
	readonly emptyText?: (i18n: I18n, loading: boolean) => string
	readonly items: (query: string, signal: AbortSignal) => Promise<T[]>
	readonly renderItem: (
		item: T,
		i18n: I18n,
	) => Readonly<{
		primary: string
		primaryClassName?: string
		secondary: string
	}>
	/** What choosing an item writes: a link, which the forum's Markdown renderer already shows. */
	readonly linkFor: (item: T) => Readonly<{ text: string; href: string }>
}

/**
 * Builds the editor extension for a suggestion popup (a keyboard / mouse list that inserts a
 * link). It is an array so a host without an editor can hand back none.
 */
export type SuggestionExtensionFactory = <T>(
	config: SuggestionExtensionConfig<T>,
) => (i18n: I18n) => Extensions

/** The pieces of the rich-text editor the host lends a plugin's `editor` entry. */
export interface WebPluginEditorHost {
	readonly createSuggestionExtension: SuggestionExtensionFactory
}

export interface WebHostBridge {
	readonly useViewer: () => ViewerDto | null
	/** The forum's `/meta` as the page was rendered with it (site, roles, limits, viewer). */
	readonly useMeta: () => MetaDto | null
	/** The new-topic page's shared modifiers; see `ComposerOptionsState`. */
	readonly useComposerOptions: () => ComposerOptionsState
	/** Whether the extension (`UiSlotDto.extId`) runs now, by `/meta`'s `extensions`. */
	readonly useExtensionRunning: (extId: string) => boolean
	readonly useThread: () => ThreadOnScreen | null
	readonly useExtAction: (extId: string) => ExtActionState
	readonly useIsTargetPost: (floor: number) => boolean
	readonly usePostHotkey: (
		id: PostHotkey,
		run: () => void,
		options: Readonly<{ enabled: boolean }>,
	) => void
	readonly ThreadList: ThreadListComponent
	readonly useThreadHref: () => ThreadHref
	readonly useOpenThreadRef: () => string | undefined
	/** The button that folds the list away beside an open thread. */
	readonly FoldListButton: () => ReactNode
	/** The panes of a page with a second column of its own (`WebPluginPageSpec.aside`). */
	readonly SidePanes: (props: SidePanesProps) => ReactNode
	/** Opens a page's `panel` beside the current page on wide screens; null closes it. */
	readonly setSidePanel: (path: string | null) => void
	/**
	 * The card of a thread link, shared with the host's hover cards (same cache): undefined while
	 * it loads, or when the thread is gone or hidden.
	 */
	readonly useQuotesPreview: (target: QuotesPreviewTarget) => QuotesPreviewCard | undefined
	/** The host's comment box (rich text while posts are Markdown); it loads its editor on demand. */
	readonly QuotesComposer: (props: QuotesComposerProps) => ReactNode
	/**
	 * The unread notification count the root loader fetched (0 when signed out or while the
	 * notifications plugin is stopped); the bell's badge.
	 */
	readonly useNotificationsUnread: () => number
	/** Whether the viewport is phone or tablet wide (no category column): the bell opens a sheet there. */
	readonly useNotificationsNarrow: () => boolean
	/** The host's member avatar, for the notification rows. */
	readonly NotificationsUserAvatar: UserAvatarComponent
	/**
	 * The signed-in member's unread private messages, kept live by the host's one connection;
	 * `enabled` false opens none (a visitor) and the count is 0.
	 */
	readonly useMessagesUnread: (enabled: boolean) => number
	/** A number that grows whenever a message arrived anywhere on the live connection: lists reload on it. */
	readonly useMessagesVersion: (enabled?: boolean) => number
	/** Whether the live connection is up (`reconnecting`: the open conversation shows a notice). */
	readonly useMessagesConnectionState: () => MessagesConnectionState
	/**
	 * Marks a conversation as the one on screen and hands its new messages to `onMessages`;
	 * `initialSeq` (the newest `seq` the page already has) seeds the connection's cursor.
	 */
	readonly useOpenMessagesConversation: (
		conversationId: string,
		initialSeq: number,
		onMessages: (messages: readonly MessagesLiveMessage[]) => void,
	) => void
	/** Tells the host the unread count changed here (a conversation was read), so its badges follow. */
	readonly setMessagesUnread: (unread: number) => void
	/** The host's member avatar (an uploaded picture, the default one, Ghost's art). */
	readonly UserAvatar: UserAvatarComponent
	/** The categories the forum stage lists for this viewer (weather summarises them on the home page). */
	readonly useWeatherCategories: () => readonly CategoryDto[]
	/** The categories as the stage lists them, with what the viewer may do in each (where a fork can go). */
	readonly useForksBoards: () => readonly ViewerCategoryDto[]
	/**
	 * Loads the editor pieces for plugins' `editor` entries (`WebPluginSpec.editor`). It is a
	 * dynamic import in the host, so the editor's code stays out of pages without a text box.
	 */
	readonly loadEditorHost: () => Promise<WebPluginEditorHost>
}

const NOOP = (): undefined => undefined

const DETACHED_COMPOSER_OPTIONS: ComposerOptionsState = Object.freeze({
	inProvider: false,
	scheduleMode: 'none',
	hasPoll: false,
	hasBounty: false,
	hasLive: false,
	anonymous: false,
	title: '',
	setScheduleMode: NOOP,
	setHasPoll: NOOP,
	setHasBounty: NOOP,
	setHasLive: NOOP,
	setAnonymous: NOOP,
	setTitle: NOOP,
})

const IDLE_ACTION: ExtActionState = Object.freeze({
	submit: () => undefined,
	busy: false,
	error: undefined,
	data: undefined,
	state: 'idle',
	json: undefined,
})

/** Outside a host (tests, storybook-like renders): nothing signed in, nothing on screen. */
const DETACHED_BRIDGE: WebHostBridge = Object.freeze({
	useViewer: () => null,
	useMeta: () => null,
	useComposerOptions: () => DETACHED_COMPOSER_OPTIONS,
	useExtensionRunning: () => false,
	useThread: () => null,
	useExtAction: () => IDLE_ACTION,
	useIsTargetPost: () => false,
	usePostHotkey: () => undefined,
	ThreadList: () => null,
	useThreadHref: () => (threadRef: string, postRef?: string | number) =>
		postRef === undefined ? `/t/${threadRef}` : `/t/${threadRef}/${postRef}`,
	useOpenThreadRef: () => undefined,
	FoldListButton: () => null,
	SidePanes: ({ aside, children }: SidePanesProps) =>
		createElement(Fragment, null, aside, children),
	setSidePanel: () => undefined,
	useQuotesPreview: () => undefined,
	QuotesComposer: () => null,
	useNotificationsUnread: () => 0,
	useNotificationsNarrow: () => false,
	NotificationsUserAvatar: () => null,
	useMessagesUnread: () => 0,
	useMessagesVersion: () => 0,
	useMessagesConnectionState: () => 'connected',
	useOpenMessagesConversation: NOOP,
	setMessagesUnread: NOOP,
	UserAvatar: () => null,
	useWeatherCategories: () => [],
	useForksBoards: () => [],
	loadEditorHost: () => Promise.resolve({ createSuggestionExtension: () => () => [] }),
})

export const WebHostContext: Context<WebHostBridge> = createContext<WebHostBridge>(DETACHED_BRIDGE)

/** The host passes one bridge, created once at module level, so hook order never changes. */
export function WebHostProvider(props: {
	readonly bridge: WebHostBridge
	readonly children: ReactNode
}): ReactNode {
	return createElement(WebHostContext.Provider, { value: props.bridge }, props.children)
}

export function useViewer(): ViewerDto | null {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useViewer()
}

/** The forum's `/meta`, or null while the API is down. */
export function useMeta(): MetaDto | null {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useMeta()
}

/** The new-topic page's shared modifiers (poll, bounty, live, schedule, anonymous). */
export function useComposerOptions(): ComposerOptionsState {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useComposerOptions()
}

/** Whether another extension runs (e.g. a feature that only works beside it). */
export function useExtensionRunning(extId: string): boolean {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useExtensionRunning(extId)
}

export function useThread(): ThreadOnScreen | null {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useThread()
}

export function useExtAction(extId: string): ExtActionState {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useExtAction(extId)
}

export function useIsTargetPost(floor: number): boolean {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useIsTargetPost(floor)
}

export function usePostHotkey(
	id: PostHotkey,
	run: () => void,
	options: Readonly<{ enabled: boolean }>,
): void {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	useContext(WebHostContext).usePostHotkey(id, run, options)
}

/** The host's thread rows (title, author, counts, category). */
export function ThreadList<T extends ThreadDto>(props: ThreadListProps<T>): ReactNode {
	const Host = useContext(WebHostContext).ThreadList
	return createElement<ThreadListProps<T>>(Host, props)
}

/** Links that open a thread beside the list on screen; keeps the list's carried query. */
export function useThreadHref(): ThreadHref {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useThreadHref()
}

/** The reference of the thread open beside the list (or about to be), if any. */
export function useOpenThreadRef(): string | undefined {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useOpenThreadRef()
}

/** The card of a thread link, from the host's cache; undefined while loading or outside a host. */
export function useQuotesPreview(target: QuotesPreviewTarget): QuotesPreviewCard | undefined {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useQuotesPreview(target)
}

/** The host's comment box for the forward dialog; draws nothing outside a host. */
export function QuotesComposer(props: QuotesComposerProps): ReactNode {
	return createElement(useContext(WebHostContext).QuotesComposer, props)
}

/** The unread notification count (0 outside a host, signed out, or with the plugin stopped). */
export function useNotificationsUnread(): number {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useNotificationsUnread()
}

/** Whether the viewport is phone or tablet wide; false on the server and the first client render. */
export function useNotificationsNarrow(): boolean {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useNotificationsNarrow()
}

/** The host's member avatar; draws nothing outside a host. */
export function NotificationsUserAvatar(props: UserAvatarProps): ReactNode {
	return createElement(useContext(WebHostContext).NotificationsUserAvatar, props)
}

/** The signed-in member's unread private messages, live; 0 while `enabled` is false. */
export function useMessagesUnread(enabled: boolean): number {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useMessagesUnread(enabled)
}

/** Grows whenever a message arrived anywhere; 0 outside a host. */
export function useMessagesVersion(enabled = true): number {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useMessagesVersion(enabled)
}

/** The live message connection's state; always connected outside a host. */
export function useMessagesConnectionState(): MessagesConnectionState {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useMessagesConnectionState()
}

/** Marks a conversation as open and receives its new messages; nothing outside a host. */
export function useOpenMessagesConversation(
	conversationId: string,
	initialSeq: number,
	onMessages: (messages: readonly MessagesLiveMessage[]) => void,
): void {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	useContext(WebHostContext).useOpenMessagesConversation(conversationId, initialSeq, onMessages)
}

/** Tells the host the unread private-message count changed; nothing outside a host. */
export function useSetMessagesUnread(): (unread: number) => void {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).setMessagesUnread
}

/** The host's member avatar; draws nothing outside a host. */
export function UserAvatar(props: UserAvatarProps): ReactNode {
	return createElement(useContext(WebHostContext).UserAvatar, props)
}

/** The categories the forum stage lists for the viewer; none outside a host. */
export function useWeatherCategories(): readonly CategoryDto[] {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useWeatherCategories()
}

/** The stage's categories with what the viewer may do in each; none outside a host. */
export function useForksBoards(): readonly ViewerCategoryDto[] {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useForksBoards()
}

/** The second column of a page (`aside: true`) and the pane beside it. */
export function SidePanes(props: SidePanesProps): ReactNode {
	return createElement(useContext(WebHostContext).SidePanes, props)
}

/** Opens a page's `panel` beside the current page on wide screens; null closes it. */
export function useSetSidePanel(): (path: string | null) => void {
	return useContext(WebHostContext).setSidePanel
}

/** Folds the list away beside an open thread; draw it in the list's own head. */
export function FoldListButton(): ReactNode {
	return createElement(useContext(WebHostContext).FoldListButton)
}

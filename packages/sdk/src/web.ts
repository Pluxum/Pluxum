import type { I18n, MessageDescriptor } from '@lingui/core'
import type { Extensions } from '@tiptap/core'
import type {
	ApiError,
	CategoryDto,
	MetaDto,
	PostDto,
	RoleDto,
	ThreadDto,
	UserDto,
} from '@pluxum/domain'
import {
	Component,
	createContext,
	createElement,
	Suspense,
	useContext,
	type ComponentType,
	type Context,
	type ErrorInfo,
	type ReactNode,
} from 'react'

import type { InsertAttachment, WebPluginEditorHost } from './web-host.ts'

export { FRONTEND_SHARED_MODULES } from './shared-modules.ts'

export const CORE_SLOTS: readonly [
	'post.footer',
	'post.reactions',
	'post.actions',
	'post.before',
	'post.after',
	'thread.badges',
	'user.header',
	'thread.sidebar',
	'category.header',
	'thread.view',
	'composer.toolbar',
	'composer.editor',
	'user.profile.tabs',
	'shell.actions',
	'shell.notice',
	'user.manage',
	'post.embeds',
	'home.sidebar',
	'home.banner',
	'category.badges',
	'thread.header',
] = [
	'post.footer',
	'post.reactions',
	'post.actions',
	'post.before',
	'post.after',
	'thread.badges',
	'user.header',
	'thread.sidebar',
	'category.header',
	'thread.view',
	'composer.toolbar',
	'composer.editor',
	'user.profile.tabs',
	'shell.actions',
	'shell.notice',
	'user.manage',
	'post.embeds',
	'home.sidebar',
	'home.banner',
	'category.badges',
	'thread.header',
]

export type CoreSlot = (typeof CORE_SLOTS)[number]

export const REPLACEABLE_COMPONENTS: readonly [
	'PostBody',
	'Avatar',
	'UserBadge',
	'PostHeader',
	'ThreadListItem',
	'Composer.Toolbar',
] = ['PostBody', 'Avatar', 'UserBadge', 'PostHeader', 'ThreadListItem', 'Composer.Toolbar']

export type ReplaceableComponent = (typeof REPLACEABLE_COMPONENTS)[number]

/**
 * The props of each replaceable component: the smallest set the host's built-in one draws from,
 * built on `@pluxum/domain` DTOs. The host owns state, links and handlers; it hands over finished
 * values (`html`, `actions`) so a replacement stays a pure view.
 */
export interface ReplaceableComponentProps {
	/** A post's text: the filtered HTML the forum core rendered, inside the floor or a reply. */
	readonly PostBody: Readonly<{
		post: PostDto
		/** What to show: `post.bodyHtml`, or without the title line an opening post repeats. */
		html: string
		/** `floor` a top-level floor, `continued` one that follows its author's floor, `reply` inside a floor. */
		variant: 'floor' | 'continued' | 'reply'
	}>
	/** A member's picture: what an extension attached, or a drawing from their ID. */
	readonly Avatar: Readonly<{
		user: UserDto
		size?: 'sm' | 'md' | 'lg' | 'xl'
	}>
	/** A role shown as a badge beside a member's name on their profile. */
	readonly UserBadge: Readonly<{
		role: RoleDto
		/** The role's name in the visitor's language. */
		label: string
	}>
	/** The head of a top-level floor: who wrote it and when, with `actions` at its end. */
	readonly PostHeader: Readonly<{
		post: PostDto
		/** Position in the thread, 1 for the opening post. */
		number: number
		/** Whether the author started the thread (the 「楼主」 tag). */
		byThreadAuthor: boolean
		/** The link to this floor was just copied. */
		copied: boolean
		/**
		 * The end of the head, finished: the floor's reactions, its number (a link to it), the reply
		 * button, the "…" menu and the dialogs it opens. Render it once.
		 */
		actions: ReactNode
	}>
	/** One topic in a list of threads. */
	readonly ThreadListItem: Readonly<{
		thread: ThreadDto
		/** Where the row opens, beside the list. */
		href: string
		isActive: boolean
		/** Set by lists that mix categories. */
		category?: Pick<CategoryDto, 'slug' | 'name'>
		showAuthor: boolean
		/** The one moment the row shows: the latest activity, or when the thread started. */
		time: 'last' | 'created'
		trailingAction?: ReactNode
	}>
	/** The buttons running extensions add to the composer's toolbar (not the editor's formatting row). */
	readonly 'Composer.Toolbar': Readonly<{
		/** Puts an uploaded file where the visitor is writing. */
		insert: InsertAttachment
		/** While writing a thread's opening post, not a reply. */
		opening: boolean
		openingKind?: 'topic' | 'note'
	}>
}

/**
 * What a replacement receives: the component's props and `Default`, the host's built-in
 * implementation taking the same props, so a replacement can wrap or decorate it instead of
 * redrawing everything.
 */
export type ReplacementProps<K extends ReplaceableComponent> = ReplaceableComponentProps[K] &
	Readonly<{ Default: ComponentType<ReplaceableComponentProps[K]> }>

/** A component that replaces the host's built-in `K` (`WebPluginSpec.replace`). */
export type ReplacementComponent<K extends ReplaceableComponent> = ComponentType<
	ReplacementProps<K>
>

/** `WebPluginSpec.replace`: at most one replacement per component. */
export type WebPluginReplacements = Readonly<{
	[K in ReplaceableComponent]?: ReplacementComponent<K>
}>

/** A call's outcome; a failure carries the API's own error, worded in the visitor's language. */
export type WebPluginApiResult<T> =
	| Readonly<{ ok: true; value: T }>
	| Readonly<{ ok: false; status: number; error: ApiError }>

/**
 * The host's in-process forum API for a page loader (no network hop, the visitor's session and
 * `Origin` travel with the call). Plugins never import app modules; this is how a loader reads
 * and writes data.
 */
export interface WebPluginApi {
	/** One call; `path` is below `/api/forum`, e.g. `/ext/forum-tags/threads?name=a`. */
	readonly call: <T>(
		path: string,
		init?: Readonly<{ method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown }>,
	) => Promise<WebPluginApiResult<T>>
	/** The value, or the failure thrown as a route error with the API's status (404 → not found page). */
	readonly orThrow: <T>(result: WebPluginApiResult<T>) => T
}

export interface WebPluginPageLoaderArgs {
	readonly request: Request
	/** The page URL: never the `.data` URL a client navigation fetches. */
	readonly url: URL
	/** Path parameters of the plugin page's `path` pattern. */
	readonly params: Readonly<Record<string, string | undefined>>
	/** 1-based page of the list (`?cpage=` beside a detail, `?page=` on its own); 1 when absent. */
	readonly page: number
	readonly api: WebPluginApi
	/** The forum's `/meta` for this visit (the host has read it already): who is signed in, what they may do. */
	readonly meta: MetaDto
	/** The visitor's language, for the title and any other text the loader words itself. */
	readonly i18n: I18n
}

/**
 * Text the host shows in its own chrome: a plain string is shown as is (a Chinese source string
 * is looked up in the catalog like any message), a Lingui `MessageDescriptor` (the plugin's
 * `msg` macro) is translated into the visitor's language.
 */
export type WebPluginText = string | MessageDescriptor

export interface WebPluginPageLoaderResult<TData = unknown> {
	/** Handed to the page component as `props.data`; must survive serialization. */
	readonly data: TData
	/**
	 * The page's heading: the browser title (followed by the site name) and the list pane's name.
	 * A `msg` descriptor is translated on the server with the request's language.
	 */
	readonly title?: WebPluginText
	/** The page's meta description (search results, link previews); none when absent or empty. */
	readonly description?: string
}

/**
 * Runs on the server for every visit to the page (and again when the list, its `carry` parameters
 * or its page change). Throw (`api.orThrow`, or a `Response`) to show an error page.
 */
export type WebPluginPageLoader<TData = unknown> = (
	args: WebPluginPageLoaderArgs,
) => Promise<WebPluginPageLoaderResult<TData>> | WebPluginPageLoaderResult<TData>

export interface WebPluginPageProps<TData = unknown, TContext = unknown> {
	/**
	 * The page path's parameters and, while its `detail` is open, the detail path's too (decoded;
	 * their names must not clash).
	 */
	readonly params: Readonly<Record<string, string | undefined>>
	readonly listPath: string | null
	/** A thread is open beside the list (`list` pages), or the page's own `detail` is open. */
	readonly detailOpen: boolean
	/** What the page's `loader` returned; undefined without one. */
	readonly data: TData
	/**
	 * The page's own `detail` (`WebPluginPageSpec.detail`), drawn by the host inside an error
	 * boundary: null on the page's own URL and for a page without a detail. Place it where the
	 * detail shows; `context` reaches the detail component as `props.context`, as an `<Outlet
	 * context>` does.
	 */
	readonly renderDetail: ((context?: TContext) => ReactNode) | null
}

/** What a page's `detail` component receives while its URL is open. */
export interface WebPluginPageDetailProps<TData = unknown, TContext = unknown> {
	/** The page path's parameters and the detail path's (decoded). */
	readonly params: Readonly<Record<string, string | undefined>>
	/** What the detail's `loader` returned; undefined without one. */
	readonly data: TData
	/** What the page passed to `renderDetail`. */
	readonly context: TContext | undefined
}

/**
 * A sub-page below a page, served at `<page path>/<detail path>` (`/messages` and
 * `/messages/:id`). It is drawn by the page itself (`renderDetail`), so the page keeps its state
 * while details change; its stage stays the page's own (the page layer), so the page decides how
 * the two share the screen and how a phone goes back.
 */
export interface WebPluginPageDetailSpec {
	/**
	 * Path below the page's, in React Router syntax (`:id`, `settings/:tab`). The page path and
	 * this together have at most 4 segments, and it never starts with the literal `t` (a list's
	 * threads). Not for `list` pages. A page's own path wins over a detail when both claim a URL.
	 */
	readonly path: string
	/** Runs beside the page's loader on every visit to a detail URL; `params` holds both paths'. */
	readonly loader?: WebPluginPageLoader
	readonly component: unknown
}

export interface WebPluginPageSpec {
	/** Pattern in React Router syntax (`/tags/:name`), at most 4 segments. Core routes win a clash. */
	readonly path: string
	/** The page is a list of threads that opens one beside it at `<path>/t/:id`. */
	readonly list?: boolean
	/** Shows the category column beside the page. */
	readonly nav?: boolean
	/** Without `list`: fills the pane beside the category column (needs `nav`) instead of a reading column. */
	readonly wide?: boolean
	/** `list` only: query parameters that define the list; carried into detail links and back. */
	readonly carry?: readonly string[]
	/** `list` only: label of the mobile "back to list" control. Defaults to 返回列表. */
	readonly backLabel?: WebPluginText
	readonly loader?: WebPluginPageLoader
	/** A sub-page of this page (not with `list`): see `WebPluginPageDetailSpec`. */
	readonly detail?: WebPluginPageDetailSpec
	readonly component: unknown
}

/**
 * Declares a page whose component and loader share one data type, so `props.data` is typed by
 * what the loader returns; with a `detail`, its component and loader share theirs, and
 * `TContext` is what the page hands the detail through `renderDetail`. Use it for entries of
 * `WebPluginSpec.pages`.
 */
export function defineWebPluginPage<TData, TDetail = undefined, TContext = unknown>(
	spec: Omit<WebPluginPageSpec, 'loader' | 'component' | 'detail'> &
		Readonly<{
			loader: WebPluginPageLoader<TData>
			component: ComponentType<WebPluginPageProps<TData, TContext>>
			detail?: Readonly<{
				path: string
				loader: WebPluginPageLoader<TDetail>
				component: ComponentType<WebPluginPageDetailProps<TDetail, TContext>>
			}>
		}>,
): WebPluginPageSpec {
	return spec
}

export interface WebPluginCommandSpec {
	readonly id: string
	readonly label: string
	readonly run: () => void | Promise<void>
}

export interface WebPluginHotkeySpec {
	readonly key: string
	readonly label: string
	readonly run: () => void
}

export interface WebPluginAdminPageSpec {
	readonly path: string
	readonly title: string
	readonly component: unknown
}

/**
 * `composer.editor`: what a plugin adds to the rich-text editor. It hands over Tiptap extensions
 * (new marks, nodes, input rules, suggestion popups) that must only write Markdown the forum's
 * renderer already shows, such as links: the server stores and renders the Markdown, not the
 * editor's document.
 */
export interface WebPluginEditorExtension {
	readonly extensions: (i18n: I18n, host: WebPluginEditorHost) => Extensions
}

export interface WebPluginSpec {
	readonly slots?: Readonly<Record<string, unknown>>
	readonly pages?: readonly WebPluginPageSpec[]
	/**
	 * Loads the plugin's editor extensions, on demand together with the editor, so none of it
	 * reaches a page without a text box (`() => import('./web/x/editor').then((m) => m.xEditor)`).
	 * Used while `/meta` lists the extension in `composer.editor`.
	 */
	readonly editor?: () => Promise<WebPluginEditorExtension>
	/**
	 * Replaces host components (`REPLACEABLE_COMPONENTS`) while the extension runs. Each one gets
	 * the component's props plus `Default`, the built-in. A throw falls back to the built-in. When
	 * several running extensions replace the same component, the site owner chooses one on the
	 * plugins page; until then the host picks the one whose extension ID sorts first.
	 */
	readonly replace?: WebPluginReplacements
	readonly commands?: readonly WebPluginCommandSpec[]
	readonly hotkeys?: readonly WebPluginHotkeySpec[]
	readonly admin?: Readonly<{ pages?: readonly WebPluginAdminPageSpec[] }>
}

/** Declares frontend slot contributions, pages, replaceable components, and admin views. */
export function defineWebPlugin<const TSpec extends WebPluginSpec>(spec: TSpec): Readonly<TSpec> {
	return Object.freeze(spec)
}

/**
 * What a plugin package's `./web` entry exports: one spec per extension ID (`UiSlotDto.extId`,
 * e.g. `forum-reactions`). A package that hosts several features (posts, modes) lists each one,
 * so the host mounts a feature's components only while `/meta` lists that extension.
 */
export interface WebPluginModule {
	readonly webPlugins: Readonly<Record<string, WebPluginSpec>>
}

/** Declares the specs a package's `./web` entry exports as `webPlugins`. */
export function defineWebPlugins<const T extends Readonly<Record<string, WebPluginSpec>>>(
	webPlugins: T,
): Readonly<T> {
	return Object.freeze(webPlugins)
}

export function isWebPluginModule(value: unknown): value is WebPluginModule {
	if (typeof value !== 'object' || value === null) return false
	const plugins: unknown = Reflect.get(value, 'webPlugins')
	return typeof plugins === 'object' && plugins !== null && !Array.isArray(plugins)
}

export interface RegisteredWebPluginEntry {
	readonly id: string
	readonly spec: WebPluginSpec
}

export interface WebPluginRuntimeValue {
	readonly epoch: number
	readonly plugins: readonly RegisteredWebPluginEntry[]
	readonly pluginConfigs: Readonly<Record<string, unknown>>
	readonly forum: Readonly<Record<string, unknown>>
}

const DEFAULT_RUNTIME_VALUE: WebPluginRuntimeValue = Object.freeze({
	epoch: 1,
	plugins: Object.freeze([]),
	pluginConfigs: Object.freeze({}),
	forum: Object.freeze({}),
})

export const WebPluginContext: Context<WebPluginRuntimeValue> =
	createContext<WebPluginRuntimeValue>(DEFAULT_RUNTIME_VALUE)

export function WebPluginProvider(props: {
	readonly value: WebPluginRuntimeValue
	readonly children: ReactNode
}): ReactNode {
	return createElement(WebPluginContext.Provider, { value: props.value }, props.children)
}

export function useForum(): Readonly<Record<string, unknown>> {
	return useContext(WebPluginContext).forum
}

export function usePluginConfig(pluginId: string): Readonly<Record<string, unknown>> | undefined {
	const { pluginConfigs } = useContext(WebPluginContext)
	// Own keys only: `toString` or `__proto__` must never resolve to a prototype member.
	if (!Object.hasOwn(pluginConfigs, pluginId)) return undefined
	const cfg = pluginConfigs[pluginId]
	if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) return undefined
	return Object.fromEntries(Object.entries(cfg))
}

export interface PluginErrorBoundaryProps {
	readonly pluginId: string
	readonly fallback?: ReactNode
	readonly children?: ReactNode
}

export interface PluginErrorBoundaryState {
	readonly hasError: boolean
	readonly message?: string
}

export class PluginErrorBoundary extends Component<
	PluginErrorBoundaryProps,
	PluginErrorBoundaryState
> {
	constructor(props: PluginErrorBoundaryProps) {
		super(props)
		this.state = { hasError: false }
	}

	static getDerivedStateFromError(error: unknown): PluginErrorBoundaryState {
		return {
			hasError: true,
			message: error instanceof Error ? error.message : String(error),
		}
	}

	override componentDidCatch(_error: unknown, _info: ErrorInfo): void {
		// Errors remain contained in this boundary so core UI keeps rendering.
	}

	override render(): ReactNode {
		if (this.state.hasError) {
			return (
				this.props.fallback ??
				createElement(
					'div',
					{
						'data-plugin-error': this.props.pluginId,
						role: 'status',
					},
					`Plugin "${this.props.pluginId}" failed to render`,
				)
			)
		}
		return this.props.children ?? null
	}
}

export function PluginSlot(props: {
	readonly name: CoreSlot | (string & {})
	readonly slotProps?: Readonly<Record<string, unknown>>
	readonly fallback?: ReactNode
}): ReactNode {
	const { plugins } = useContext(WebPluginContext)
	const entries: ReactNode[] = []

	for (const entry of plugins) {
		const rawComponent = entry.spec.slots?.[props.name]
		if (typeof rawComponent !== 'function') continue
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked function component
		const SlotComponent = rawComponent as ComponentType<Readonly<Record<string, unknown>>>
		entries.push(
			createElement(
				PluginErrorBoundary,
				{ key: `${entry.id}:${props.name}`, pluginId: entry.id, fallback: props.fallback },
				createElement(
					Suspense,
					{ fallback: props.fallback ?? null },
					createElement(SlotComponent, props.slotProps ?? {}),
				),
			),
		)
	}

	if (entries.length === 0) return null
	return createElement('div', { 'data-plugin-slot': props.name }, ...entries)
}

export * from './web-host.ts'

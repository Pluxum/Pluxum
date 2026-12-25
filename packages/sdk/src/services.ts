// The forum's `forum` and `api` services as plugins see them. `@pluxum/core` implements them;
// `@pluxum/sdk/forum` puts them on `Services`, so a plugin outside this repository gets them typed.
import type {
	ErrorKey,
	ErrorParams,
	FooterIcon,
	FooterLinkDto,
	ForumError,
	ForumErrorCode,
	ForumNotification,
	ForumResource,
	LocalizedStrings,
	PermissionDefault,
	Principal,
	RateBucket,
	SiteDto,
	ThreadKind,
	UiSlot,
	UserDto,
} from '@pluxum/domain'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { Result } from 'better-result'

/** Every forum operation resolves to its value or an expected, user-presentable failure. */
export type ForumResult<T> = Result<T, ForumError>

/** The entities whose DTOs carry extension data. */
export type ExtendableEntity = 'thread' | 'post' | 'user'

/** Extra data for threads, posts or users, contributed by an extension plugin that keeps its own tables. */
export type EntityExtensionContribution = Readonly<{
	/** The extension's ID, e.g. `forum-reactions`; also the key of its data in a DTO's `ext`. */
	id: string
	entity: ExtendableEntity
	/**
	 * The extension's data for one page of entities, keyed by entity ID, in a single batch: the
	 * core calls this once per page, never once per entity. Values must be plain JSON data. An
	 * entity missing from the result simply gets nothing. `viewer` is who is reading.
	 */
	load: (ids: readonly string[], viewer: Principal) => Promise<ReadonlyMap<string, unknown>>
}>

/** The slots an extension fills in the frontend, which ships the matching components. */
export type UiSlotContribution = Readonly<{
	/** The extension's ID; the frontend looks its components up under this ID. */
	id: string
	/**
	 * Empty for an extension that only serves pages (`WebPluginSpec.pages`): registering still
	 * tells `/meta` (`extensions`) that it runs, which is what lets the frontend serve its pages.
	 */
	slots: readonly UiSlot[]
}>

/** Text for `screenText`, with the thread it belongs to when there is one. */
export type ScreenedText = Readonly<{ body: string; categoryId: string; threadId: string }>

/** What a plugin is told when an account is removed. */
export type UserRemoval = Readonly<{
	/** The account going away; its Pluxum Core row is deleted right after every handler ran. */
	userId: string
	/** The Ghost account, which takes over what the removed account authored. */
	ghostId: string
}>

/**
 * A plugin's part in removing an account, contributed by a plugin that keeps rows about users:
 * hand what the account authored to Ghost (`ghostId`) and delete what was only theirs (follows,
 * read marks, preferences). Pluxum Core does the same for its own tables afterwards.
 */
export type UserRemovalContribution = Readonly<{
	/** Stable contribution ID, e.g. `forum-reactions.removal`. */
	id: string
	remove: (removal: UserRemoval) => void | Promise<void>
}>

/**
 * Links a plugin puts in the site footer while it runs. Plain data: the frontend draws them, so
 * a plugin needs no frontend code of its own.
 */
export type FooterLinkContribution = Readonly<{
	/** The contributor's ID, e.g. `forum-docs`. */
	id: string
	/** Title of the column the text `links` go in; contributors with the same title share it. */
	group?: string
	/** Optional per-locale overrides for `group`. */
	groupI18n?: LocalizedStrings
	/** Text links, shown in the `group` column. */
	links?: readonly FooterLinkDto[]
	/** Icon-only links in the footer's bottom row. */
	icons?: ReadonlyArray<FooterLinkDto & Readonly<{ icon: FooterIcon }>>
	/** Short plain-text lines for the footer's bottom row (licence, filing number, ...). */
	notes?: readonly string[]
	/** Optional per-locale overrides aligned with `notes`. */
	notesI18n?: Readonly<Record<string, readonly string[]>>
	/** Asks for the built-in "站内" column of forum pages. */
	siteLinks?: boolean
}>

/** One entry a plugin puts in the command palette: a place to go. */
export type PaletteCommandInput = Readonly<{
	/** Unique within the contributor, e.g. `queue`. */
	id: string
	label: string
	/** Optional per-locale overrides for `label`. */
	labelI18n?: LocalizedStrings
	/** The palette's section for it; default `前往`. */
	group?: string
	/** Optional per-locale overrides for `group`. */
	groupI18n?: LocalizedStrings
	/** Extra words the palette matches besides the label. */
	keywords?: readonly string[]
	/** A forum path or an http(s) URL; the frontend navigates to it. */
	href: string
	/** Shown only to signed-in viewers; default: everyone, guests included. */
	signedIn?: boolean
	/** Shown only to viewers who hold this permission node outside any category. */
	permission?: string
}>

/**
 * Commands a plugin offers in the command palette while it runs. Plain data: the frontend draws
 * and runs them, so a plugin needs no frontend code of its own.
 */
export type PaletteCommandContribution = Readonly<{
	/** The contributor's ID, e.g. `forum-moderation`. */
	id: string
	commands: readonly PaletteCommandInput[]
}>

/** One node as a plugin declares it; `default` null (or absent) means nobody holds it unasked. */
export type PermissionNodeInput = Readonly<{
	node: string
	label: string
	labelI18n?: LocalizedStrings
	description?: string
	descriptionI18n?: LocalizedStrings
	default?: PermissionDefault
	/** Whether a category may override it; default false. */
	contextual?: boolean
	/** Whether unauthenticated guests may hold it when granted; implied true when `default === 'guest'`. */
	guestAllowed?: boolean
}>

/** The nodes one plugin declares, under its contribution ID (e.g. `forum-messages`). */
export type PermissionContribution = Readonly<{
	id: string
	/** The plugin's name, heading its nodes on the admin page. */
	label: string
	labelI18n?: LocalizedStrings
	nodes: readonly PermissionNodeInput[]
}>

/** A write that is about to happen, handed to synchronous `beforeWrite` hooks for inspection. */
export type PostBeforeWriteEvent =
	| Readonly<{
			kind: 'thread.create'
			principal: Principal
			categoryId: string
			/** `note` for a post to the stream (its `title` is empty). */
			threadKind: ThreadKind
			title: string
			body: string
	  }>
	| Readonly<{
			kind: 'thread.update'
			principal: Principal
			categoryId: string
			threadId: string
			title: string
	  }>
	| Readonly<{
			kind: 'post.create'
			principal: Principal
			categoryId: string
			threadId: string
			/** The top-level post it replies inside, or null for a top-level reply. */
			parentId: string | null
			body: string
	  }>
	| Readonly<{
			kind: 'post.update'
			principal: Principal
			categoryId: string
			threadId: string
			postId: string
			opening: boolean
			body: string
	  }>

/**
 * A write that passed validation and permission checks and is about to open its transaction,
 * handed to asynchronous `admit` hooks (rate limits, quotas). Only who is writing and what kind
 * of write it is: the content checks belong to `beforeWrite`.
 */
export type PostAdmitEvent = Readonly<{
	kind: PostBeforeWriteEvent['kind']
	principal: Principal
}>

export type PostHookRejectionCode = Extract<ForumErrorCode, 'invalid' | 'forbidden'>

/** Returned by an `admit` hook that refuses the write. */
export type PostAdmitRejection = Readonly<{
	code?: PostHookRejectionCode | 'rate_limited'
	message: string
	/** What went wrong as data, for clients that word it themselves (see `@pluxum/domain` errors). */
	key?: ErrorKey
	params?: ErrorParams
}>

/** Returned by a `beforeWrite` hook when it refuses the write; `code` defaults to `'invalid'`. */
export type PostHookRejection = Readonly<{
	code?: PostHookRejectionCode
	message: string
	key?: ErrorKey
	params?: ErrorParams
}>

/** Facts about a thread or post write that has been committed to the core database. */
export type PostAfterWriteEvent =
	| Readonly<{
			kind: 'thread.created'
			principal: Principal
			/** Whether the thread hides who wrote in it; `authorId` is then never to be shown. */
			anonymous: boolean
			categoryId: string
			threadId: string
			threadRef: string
			threadKind: ThreadKind
			postId: string
			authorId: string
			title: string
			body: string
			createdAt: string
			/** Published by a schedule rather than typed just now. */
			scheduled: boolean
	  }>
	| Readonly<{
			kind: 'thread.updated'
			principal: Principal
			/** Whether the thread hides who wrote in it; `authorId` is then never to be shown. */
			anonymous: boolean
			categoryId: string
			/** Where the thread was before this write: differs from `categoryId` after a move. */
			previousCategoryId: string
			threadId: string
			threadRef: string
			threadKind: ThreadKind
			postId: string
			authorId: string
			title: string
			body: string
			pinned: boolean
			locked: boolean
			createdAt: string
	  }>
	| Readonly<{
			kind: 'thread.deleted'
			principal: Principal
			/** Whether the thread hides who wrote in it; `authorId` is then never to be shown. */
			anonymous: boolean
			categoryId: string
			threadId: string
			authorId: string
	  }>
	| Readonly<{
			kind: 'post.created'
			principal: Principal
			/** Whether the thread hides who wrote in it; `authorId` is then never to be shown. */
			anonymous: boolean
			categoryId: string
			threadId: string
			threadRef: string
			threadKind: ThreadKind
			threadAuthorId: string
			/** Empty for a note. */
			threadTitle: string
			postId: string
			postNumber: number
			/** The top-level post this reply sits inside ("楼中楼"), or null for a top-level reply. */
			parentId: string | null
			/** Author of that top-level post; null for a top-level reply. */
			parentAuthorId: string | null
			/** Inside a floor: the author of the reply it answered, when it answered one. */
			replyToAuthorId: string | null
			/** The thread's last activity before this reply ("revived after 400 days"). */
			previousLastPostAt: string
			authorId: string
			body: string
			createdAt: string
			/** Published by a schedule rather than typed just now. */
			scheduled: boolean
	  }>
	| Readonly<{
			kind: 'post.updated'
			principal: Principal
			/** Whether the thread hides who wrote in it; `authorId` is then never to be shown. */
			anonymous: boolean
			categoryId: string
			threadId: string
			threadRef: string
			threadTitle: string
			postId: string
			postNumber: number
			authorId: string
			opening: boolean
			body: string
			createdAt: string
			editedAt: string
	  }>
	| Readonly<{
			kind: 'post.deleted'
			principal: Principal
			/** Whether the thread hides who wrote in it; `authorId` is then never to be shown. */
			anonymous: boolean
			categoryId: string
			threadId: string
			postId: string
			authorId: string
	  }>

/** Pre-write validation and/or post-write notification contributed by an extension plugin. */
export type PostHookContribution = Readonly<{
	/** Stable contribution ID, e.g. `forum-moderation.filter` or `forum-search.indexer`. */
	id: string
	/**
	 * Asynchronous admission before a write opens its transaction: runs after the core's own
	 * validation and permission checks, and may refuse with `rate_limited`. A hook that throws or
	 * takes too long is skipped, so a broken limiter never blocks writing.
	 */
	admit?: (event: PostAdmitEvent) => PostAdmitRejection | void | Promise<PostAdmitRejection | void>
	/**
	 * Synchronous check before a thread or post is created or edited. Returning a rejection aborts
	 * the write with that error; returning undefined lets it proceed.
	 */
	beforeWrite?: (event: PostBeforeWriteEvent) => PostHookRejection | void
	/**
	 * Asynchronous notification after a thread or post write has been committed. Failures are
	 * logged and never roll back the committed write.
	 */
	afterWrite?: (event: PostAfterWriteEvent) => void | Promise<void>
}>

/** At most `limit` calls per `windowSeconds`. `bucket` words the refusal; default `actions`. */
export type ExtActionRate = Readonly<{
	limit: number
	windowSeconds: number
	bucket?: RateBucket
}>

/** How the fixed ingress reaches an action: `GET` reads, `POST` changes something. */
export type ExtActionMethod = 'GET' | 'POST'

/**
 * One endpoint of an extension plugin behind the fixed ingress
 * `GET|POST /api/forum/ext/:extId/:action`. Extensions cannot mount routes of their own; they
 * hand the ingress a handler together with the contract it must enforce for them.
 */
export type ExtActionContribution<
	Input extends StandardSchemaV1 = StandardSchemaV1,
	Output extends StandardSchemaV1 = StandardSchemaV1,
> = Readonly<{
	/** The extension's ID and the first path segment, e.g. `forum-reactions`. */
	extId: string
	/** The second path segment, e.g. `react`. */
	action: string
	method: ExtActionMethod
	/** Additional scopes needed when the caller uses a bearer token. */
	scopes?: readonly string[]
	/** Whether a guest is turned away (401) before the handler runs. */
	login: boolean
	/**
	 * How often one caller may use the action; past it the ingress answers 429. Counted per account
	 * (a bot spends its owner's), or per client address for guests.
	 */
	rate?: ExtActionRate
	/**
	 * What the caller must send: the JSON body of a `POST`, the query of a `GET` (so only string
	 * properties there). Anything else is answered with 422; unknown properties are removed.
	 */
	input: Input
	/** What the action answers. A result that does not match is a server fault (500). */
	output: Output
	/**
	 * Runs the action. The principal is already resolved and, for a `POST`, the request is known
	 * not to be cross-site; finer permission checks on the target entity are the handler's job.
	 */
	handle: (request: {
		principal: Principal
		input: StandardSchemaV1.InferOutput<Input>
		signal: AbortSignal
	}) => Promise<ForumResult<StandardSchemaV1.InferOutput<Output>>>
}>

/** A binary object served by an extension behind `GET /api/forum/ext/:extId/files/:fileId`. */
export type ExtFileObject = Readonly<{
	body: ArrayBuffer | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array<ArrayBuffer>>
	contentType: string
	size?: number
	filename?: string
	etag?: string
	/** Whether the URL is content-addressed or otherwise immutable and can be cached long-term. */
	immutable?: boolean
}>

export type ExtFileContribution = Readonly<{
	/** The extension's ID and the `:extId` segment, e.g. `forum-attachments`. */
	extId: string
	read: (request: {
		principal: Principal
		fileId: string
		ifNoneMatch?: string | null
	}) => Promise<ForumResult<ExtFileObject | 'not_modified'>>
}>

/**
 * The `forum` service: accounts, permissions and the places a plugin can extend. Every `register…`
 * returns a disposer; what a plugin registered is also withdrawn when it stops.
 */
export interface ForumService {
	/**
	 * Whether the principal may take `action`, a core action or a registered permission node. Roles,
	 * grants and bans count. An action nobody registered is refused.
	 */
	can(principal: Principal, action: string, resource?: ForumResource): boolean
	/** An account as a principal, for work outside a request; null is a guest. */
	principalOf(userId: string | null): Promise<Principal>
	/** An account by its ID or handle, as `viewer` (default: a guest) sees it. */
	getUser(userRef: string, viewer?: Principal): Promise<ForumResult<UserDto>>
	findUserByHandle(handle: string): Promise<UserDto | null>
	/** The site's name and branding. */
	site(): SiteDto
	/**
	 * Puts text a plugin is about to store through what posts go through: write limits, banned words,
	 * link rules. Call it after the plugin's own permission check; an error is the refusal.
	 */
	screenText(principal: Principal, text: ScreenedText): Promise<ForumResult<void>>
	/** Hands a notice to the running notification channels; answers with the IDs of those that took it. */
	deliverNotification(notification: ForumNotification): Promise<string[]>
	/** Names the slots the plugin's frontend fills. Its pages, too, are served only while this stands. */
	registerUiSlots(contribution: UiSlotContribution): () => void
	registerEntityExtension(contribution: EntityExtensionContribution): () => void
	registerPermissions(contribution: PermissionContribution): () => void
	registerPostHook(contribution: PostHookContribution): () => void
	registerUserRemoval(contribution: UserRemovalContribution): () => void
	registerFooterLinks(contribution: FooterLinkContribution): () => void
	registerPaletteCommands(contribution: PaletteCommandContribution): () => void
}

/** The `api` service: a plugin's own endpoints under `/api/forum/ext/<extId>/`. */
export interface ApiService {
	/**
	 * Serves `GET|POST /api/forum/ext/:extId/:action`. The host resolves the caller, refuses
	 * cross-site writes and guests where login is required, and checks input and output.
	 */
	registerExtAction<Input extends StandardSchemaV1, Output extends StandardSchemaV1>(
		contribution: ExtActionContribution<Input, Output>,
	): () => void
	/** Serves binary files at `GET /api/forum/ext/:extId/files/:fileId`. */
	registerExtFile(contribution: ExtFileContribution): () => void
}

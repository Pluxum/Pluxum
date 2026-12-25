import type { RoleId } from './permissions.ts'
import type { ErrorKey, ErrorParams } from './errors.ts'
import type { NoticeKey, NoticeParams } from './notices.ts'
import type { CategoryI18n, LocalizedStrings, RoleI18n, SiteI18n } from './locales.ts'

// Wire shapes shared by forum-api and the frontend. Timestamps are ISO 8601 strings.

export type UserDto = Readonly<{
	id: string
	handle: string
	displayName: string
	ext?: ExtensionData
}>

/** One entry of the command palette that a running plugin offers. */
export type PaletteCommandDto = Readonly<{
	/** `<contributor>.<command>`, unique. */
	id: string
	label: string
	labelI18n?: LocalizedStrings
	group: string
	groupI18n?: LocalizedStrings
	keywords: string[]
	/** A forum path or an http(s) URL. */
	href: string
	/** Whether `href` leaves the forum. */
	external: boolean
}>

/** Who is around: the overview's community panel. */
export type CommunityDto = Readonly<{
	members: number
	/** The newest members, newest first. */
	newMembers: UserDto[]
	/** Members with the most posts in the last `days` days (in categories the viewer may see). */
	activeMembers: Array<Readonly<{ user: UserDto; posts: number }>>
	days: number
}>

/**
 * `board`: an ordinary category of titled topics. `stream`: where notes go (short untitled
 * posts, like a microblog); navigation and category lists leave it out.
 */
export type CategoryKind = 'board' | 'stream'

export type CategoryDto = Readonly<{
	id: string
	slug: string
	name: string
	description: string
	i18n?: CategoryI18n
	position: number
	kind: CategoryKind
	threadCount: number
	postCount: number
}>

/** A category as one viewer sees it in the category list: with what they may do there. */
export type ViewerCategoryDto = CategoryDto &
	Readonly<{ can: Readonly<{ createThread: boolean; reply: boolean }> }>

/** A role an account holds directly; `categoryId` null globally, `expiresAt` null for a lasting one. */
export type UserRoleDto = Readonly<{
	roleId: string
	categoryId: string | null
	expiresAt: string | null
}>

/** An account's assigned roles, for someone who may manage them, and which they may assign. */
export type UserRolesDto = Readonly<{
	roles: UserRoleDto[]
	/** Roles the viewer may give or take, strongest first. */
	assignable: RoleDto[]
	/** Whether the viewer outranks this account (or is admin) and may manage its roles. */
	canManage: boolean
}>

/** A role as everyone may see it: its name, and how its badge looks. */
export type RoleDto = Readonly<{
	id: string
	name: string
	i18n?: RoleI18n
	weight: number
	/** CSS colour of the badge (`#rrggbb`), or null for the default one. */
	color: string | null
	/** Whether holders show the role as a badge on their profile and posts. */
	badge: boolean
}>

/**
 * Data that extension plugins attach to an entity, keyed by extension ID (`forum-reactions`). An
 * extension that is not running, failed or had nothing to say is simply absent: readers must
 * treat every key as optional and its value as untrusted in shape.
 */
export type ExtensionData = Readonly<Record<string, unknown>>

/** `topic`: a titled thread in a board. `note`: an untitled one in the stream, shown as a card. */
export type ThreadKind = 'topic' | 'note'

export type ThreadDto = Readonly<{
	id: string
	number: number
	slug: string
	/** Canonical URL segment (`1001` or `1001-ascii-slug`). */
	ref: string
	categoryId: string
	kind: ThreadKind
	/** Empty for a note. */
	title: string
	author: UserDto
	createdAt: string
	lastPostAt: string
	replyCount: number
	pinned: boolean
	locked: boolean
	/**
	 * A note's opening post, in thread lists only, so a feed can show the note as a card. Absent
	 * for topics and on the thread page (whose posts include it).
	 */
	opening?: PostDto
	/**
	 * A note's newest visible reply, in the overview feed only, so the card can show it under the
	 * note. Absent when the note has no replies, for topics and everywhere else.
	 */
	latestReply?: PostDto
	ext: ExtensionData
}>

/**
 * How a post body was rendered: `markdown` by the content renderer plugin, `plain` when none is
 * running and the source is shown as written.
 */
export type BodyFormat = 'markdown' | 'plain'

export type PostDto = Readonly<{
	id: string
	threadId: string
	/** 1-based floor number inside the thread (`1` for the opening post). */
	number: number
	/**
	 * The top-level post this one replies to inside the thread ("楼中楼"), or null for a top-level
	 * post. Only one level deep: a reply to a reply hangs under the same top-level post.
	 */
	parentId: string | null
	/** For a reply inside a floor: the author it answers when that is not the floor's author. */
	replyTo: UserDto | null
	author: UserDto
	/** Source text as written, for editing; empty when the post was deleted. */
	body: string
	/**
	 * The body as HTML that is safe to insert into a page. For `plain` it is the escaped source
	 * without any markup, so line breaks need `white-space: pre-wrap`.
	 */
	bodyHtml: string
	bodyFormat: BodyFormat
	createdAt: string
	editedAt: string | null
	deleted: boolean
	/** What the current viewer may do with this post. */
	can: Readonly<{ edit: boolean; delete: boolean }>
	/**
	 * On the thread page, for a top-level post: the first replies inside it, oldest first, and how
	 * many there are in all (`listReplies` pages through the rest). Absent everywhere else.
	 */
	replies?: Readonly<{ items: PostDto[]; total: number }>
	ext: ExtensionData
}>

/** A post body rendered without saving it, for previews and for comparing two sources. */
export type PreviewDto = Readonly<{
	bodyHtml: string
	bodyFormat: BodyFormat
}>

/** A notification delivered through the forum's notification channels. */
export type ForumNotification = Readonly<{
	id: string
	recipientId: string
	kind: string
	/** The finished Chinese title; `titleKey` and `titleParams` let a client word it itself. */
	title: string
	titleKey?: NoticeKey
	titleParams?: NoticeParams
	body?: string
	path?: string
	threadId?: string
	postId?: string
	actor?: UserDto | null
	createdAt: string
}>

/** A persisted in-app notification item returned by `forum-notifications`. */
export type NotificationDto = Readonly<{
	id: string
	recipientId: string
	kind: string
	title: string
	titleKey: NoticeKey | null
	titleParams: NoticeParams | null
	body: string | null
	path: string | null
	threadId: string | null
	postId: string | null
	actor: UserDto | null
	read: boolean
	readAt: string | null
	createdAt: string
}>

export type NotificationPageDto = PageDto<NotificationDto> &
	Readonly<{
		unreadCount: number
	}>

export type SearchRequest = Readonly<{
	query: string
	categoryId?: string
	authorId?: string
	threadsOnly?: boolean
	page?: number
	pageSize?: number
}>

export type SearchHitDto = Readonly<{
	postId: string
	postNumber: number
	threadId: string
	threadRef: string
	categoryId: string
	opening: boolean
	title: string
	/** Safe HTML excerpt where matched terms are wrapped in `<mark>`. */
	snippetHtml: string
	author: UserDto
	createdAt: string
}>

export type SearchPageDto = PageDto<SearchHitDto>

export type ModerationTargetType = 'post' | 'thread' | 'message'

export type ModerationReportStatus = 'open' | 'resolved' | 'dismissed'

export type ModerationQueueStatus = ModerationReportStatus | 'all'

export type ModerationReportDto = Readonly<{
	id: string
	targetType: ModerationTargetType
	targetId: string
	threadId: string | null
	postId: string | null
	reason: string
	status: ModerationReportStatus
	reporter: UserDto
	targetAuthor: UserDto | null
	resolutionNote: string | null
	resolvedBy: UserDto | null
	resolvedAt: string | null
	createdAt: string
}>

export type ModerationQueuePageDto = PageDto<ModerationReportDto> &
	Readonly<{
		openCount: number
	}>

export type ModerationLogDto = Readonly<{
	id: string
	actor: UserDto
	action: string
	targetType: string
	targetId: string
	targetUser: UserDto | null
	detail: string | null
	createdAt: string
}>

export type ModerationLogPageDto = PageDto<ModerationLogDto>

export type UserBanStatusDto = Readonly<{
	banned: boolean
	reason?: string
	expiresAt?: string | null
}>

export type PageDto<T> = Readonly<{
	items: T[]
	page: number
	pageSize: number
	total: number
}>

export type CategorySummaryDto = Readonly<{
	id: string
	slug: string
	name: string
	i18n?: CategoryI18n
}>

export type RecentThreadDto = ThreadDto &
	Readonly<{
		category: CategorySummaryDto
	}>

export type RecentThreadsDto = PageDto<RecentThreadDto>

export type CategoryThreadsDto = Readonly<{
	category: CategoryDto
	threads: PageDto<ThreadDto>
	can: Readonly<{ createThread: boolean }>
}>

export type ThreadDetailDto = Readonly<{
	thread: ThreadDto
	category: CategoryDto
	/** One page of top-level posts; replies inside a floor ride along on each post's `replies`. */
	posts: PageDto<PostDto>
	can: Readonly<{
		reply: boolean
		edit: boolean
		delete: boolean
		moderate: boolean
		/** Move the thread to another category (a note: turn it into a topic). */
		move: boolean
	}>
}>

/** One version of a post's body: the original, an edit, or the current text. */
export type PostVersionDto = Readonly<{
	/** 1 for the original, counting up to the current body. */
	number: number
	/** What `PUT /posts/:id/history/:revisionId` names; null for the current body. */
	revisionId: string | null
	/** Empty for a hidden version, except to those who moderate the thread. */
	body: string
	/** Withdrawn from the public history by the author or a moderator. */
	hidden: boolean
	/** Whether the viewer may hide it, or show it again when it is hidden. */
	canHide: boolean
	/** Who wrote this version: the author for the original, then whoever made each edit. */
	editor: UserDto
	createdAt: string
}>

/** A post's edit history, oldest version first; one version when it was never edited. */
export type PostHistoryDto = Readonly<{
	postId: string
	/** How many of the oldest versions a long history leaves out. */
	omitted: number
	versions: PostVersionDto[]
}>

/** Where a floor sits on its thread's pages: what a link to `/t/<ref>/<floor>` resolves to. */
export type FloorLocationDto = Readonly<{
	threadRef: string
	floor: number
	/** The page of top-level posts that shows the floor (or the floor it replies inside). */
	page: number
	/** The top-level floor it replies inside, or null when it is top-level itself. */
	parentFloor: number | null
}>

export type ViewerDto = Readonly<{
	user: UserDto | null
	/** Held roles, implied ones included, weakest first. */
	roles: RoleId[]
	/**
	 * The permission nodes the viewer holds outside any category, for showing or hiding UI. The
	 * server still checks every action itself.
	 */
	permissions: string[]
	can: Readonly<{ manageCategories: boolean; manageRoles: boolean; postNote: boolean }>
	/**
	 * The home page's 「关注」 feed: `available` while a follow plugin runs and the viewer is signed
	 * in, `any` once they follow at least one person or category (it is then their default tab).
	 */
	following: Readonly<{ available: boolean; any: boolean }>
}>

export type UserProfileDto = Readonly<{
	user: UserDto
	/** Held roles, implied ones included, weakest first. */
	roles: RoleId[]
	createdAt: string
	threadCount: number
	postCount: number
	/** Topics or notes, as asked (`kind`). */
	threads: PageDto<ThreadDto>
	noteCount: number
	can: Readonly<{ edit: boolean }>
	ext: ExtensionData
	/**
	 * The Ghost account, which holds what deleted accounts wrote: its counts are zero and its
	 * list empty, and clients show only its name.
	 */
	ghost: boolean
}>

/** The places in the frontend where extension plugins may show a component of their own. */
export const UI_SLOTS = [
	'post.footer',
	/** In a floor's head and under a note's card: one-press answers to a post (a like, an emoji). */
	'post.reactions',
	'post.actions',
	'thread.sidebar',
	'thread.view',
	'category.header',
	'post.before',
	'post.after',
	'thread.badges',
	'user.header',
	'user.profile.tabs',
	'composer.toolbar',
	'composer.editor',
	'shell.actions',
	/** Above every page's content, in the shell: a notice about the signed-in member (an unconfirmed address). */
	'shell.notice',
	/** In the dialog where staff manage a member's account, on the member's profile. */
	'user.manage',
	/** Once per page: turns links in rendered posts into cards (a quoted thread). */
	'post.embeds',
	/** Beside the home feed on wide screens, under the community panel (hot topics). */
	'home.sidebar',
	/** Above the home feed (e.g. "While you were away" recap). */
	'home.banner',
	/** Beside a category's name in the home page's list of categories (weather). */
	'category.badges',
	/** Inside a thread's header meta/status area (presence, live stream bar). */
	'thread.header',
	/** No component: a running extension here serves the thread page's social card image. */
	'thread.social',
] as const
export type UiSlot = (typeof UI_SLOTS)[number]

export function isUiSlot(value: unknown): value is UiSlot {
	return UI_SLOTS.some((slot) => slot === value)
}

/** One running extension that fills a slot; the frontend ships the component for it. */
export type UiSlotDto = Readonly<{
	slot: UiSlot
	extId: string
}>

/** Glyphs a footer icon link may use; the frontend draws each one. */
export const FOOTER_ICONS = ['github', 'rss', 'mail', 'link'] as const
export type FooterIcon = (typeof FOOTER_ICONS)[number]

export function isFooterIcon(value: unknown): value is FooterIcon {
	return FOOTER_ICONS.some((icon) => icon === value)
}

/** A link in the site footer. `href` is a forum path (`/...`) or an http(s) URL. */
export type FooterLinkDto = Readonly<{ label: string; labelI18n?: LocalizedStrings; href: string }>

/** Footer links, merged across contributors. */
export type FooterLinksDto = Readonly<{
	/** Columns of text links; contributors naming the same title share one column. */
	groups: Array<Readonly<{ title: string; titleI18n?: LocalizedStrings; links: FooterLinkDto[] }>>
	/** Icon-only links in the footer's bottom row. */
	icons: Array<FooterLinkDto & Readonly<{ icon: FooterIcon }>>
}>

/** The site footer: the forum's configured links first, then those of running plugins. */
export type FooterDto = FooterLinksDto &
	Readonly<{
		/** Short lines in the bottom row: licence, filing number, copyright, ... */
		notes: string[]
		/** Per-locale overrides aligned with `notes`. */
		notesI18n?: Readonly<Record<string, readonly string[]>>
		/** Whether to show the built-in "站内" column (forum pages) before the link columns. */
		siteLinks: boolean
	}>

/** The forum's colour themes; colours live in the web app's CSS under `[data-theme]`. */
export const THEME_IDS = ['nord', 'dusk', 'frost', 'sand'] as const
export type ThemeId = (typeof THEME_IDS)[number]

/**
 * Images an operator can upload in `/admin` to replace the built-in Pluxum brand:
 * `logo` (the square mark in the header, footer and social cards), `icon` (the browser tab and
 * home-screen icon) and `social` (the site-wide link preview image, 1200 × 630).
 */
export const BRAND_ASSET_KINDS = ['logo', 'icon', 'social'] as const
export type BrandAssetKind = (typeof BRAND_ASSET_KINDS)[number]

export function isBrandAssetKind(value: unknown): value is BrandAssetKind {
	return typeof value === 'string' && (BRAND_ASSET_KINDS as readonly string[]).includes(value)
}

/** The forum's name, blurbs and brand, configured in `/admin`. */
export type SiteDto = Readonly<{
	/** Shown in the header, page titles and social cards. */
	name: string
	/** One line under the name in the footer. */
	tagline: string
	/** The home page's meta description. */
	description: string
	/** Optional per-locale overrides for `name`, `tagline`, and `description`. */
	i18n?: SiteI18n
	/** The theme a visitor sees until they pick one. */
	defaultTheme: ThemeId
	/** Forum-relative URLs of uploaded brand images; null keeps the built-in one. */
	brand: Readonly<Record<BrandAssetKind, string | null>>
}>

export type MetaDto = Readonly<{
	viewer: ViewerDto
	auth: Readonly<{
		/** Whether the forum can sign anyone in right now, by any method. */
		loginAvailable: boolean
		/** Sign-in through the configured OpenID Connect provider (`/api/forum/auth/login`). */
		provider: boolean
		/** The provider button's text set by the operator; null keeps the web app's wording. */
		providerLabel: string | null
		/** Optional per-locale overrides for `providerLabel`. */
		providerLabelI18n?: LocalizedStrings
		/** Sign-in with email and password (the Pluxum Accounts plugin is running). */
		password: boolean
	}>
	search: Readonly<{
		/** Whether a search provider plugin is currently running. */
		available: boolean
	}>
	limits: Readonly<{
		categoryNameMax: number
		threadTitleMax: number
		postBodyMax: number
		noteBodyMax: number
		displayNameMax: number
		handleMax: number
	}>
	content: Readonly<{
		/** How new posts will be rendered right now; the composer offers formatting only for `markdown`. */
		format: BodyFormat
	}>
	/** The stream notes are posted to, or null when there is none the viewer may see. */
	stream: CategorySummaryDto | null
	/** The Ghost account (deleted accounts' posts), drawn with its own avatar; null until it exists. */
	ghostUserId: string | null
	/** Every role, strongest first: names and badges for the roles DTOs name by ID. */
	roleList: RoleDto[]
	/** Slots filled by the extensions that are running, in display order. */
	uiSlots: UiSlotDto[]
	/**
	 * IDs of the running extensions (`UiSlotDto.extId`), also those that fill no slot and only
	 * serve pages. The frontend enables an extension's pages and parts by this list.
	 */
	extensions: string[]
	/**
	 * The site owner's choice per replaceable component: the extension that draws it, or null for
	 * the built-in one. A component that is not listed is left to the host.
	 */
	replacements: Readonly<Record<string, string | null>>
	site: SiteDto
	/** The configured footer plus the links running plugins put in it. */
	footer: FooterDto
}>

export const FORUM_ERROR_CODES = [
	'invalid',
	'unauthenticated',
	'forbidden',
	'not_found',
	'conflict',
	'unavailable',
	'rate_limited',
] as const
export type ForumErrorCode = (typeof FORUM_ERROR_CODES)[number]

export const FORUM_ERROR_HTTP_STATUS: Readonly<Record<ForumErrorCode, number>> = {
	invalid: 422,
	unauthenticated: 401,
	forbidden: 403,
	not_found: 404,
	conflict: 409,
	unavailable: 503,
	rate_limited: 429,
}

/**
 * An expected, recoverable failure of a forum operation. `key` and `params` say what happened
 * (see errors.ts); `message` is the Chinese fallback and is safe to show to users.
 */
export type ForumError = Readonly<{
	code: ForumErrorCode
	message: string
	key?: ErrorKey
	params?: ErrorParams
}>

/**
 * Error as the HTTP API reports it. `unavailable`: a dependency (session store, identity provider)
 * is down and retrying later may work; `internal` covers other failures outside the forum's rules.
 */
export type ApiError = Readonly<{
	code: ForumErrorCode | 'internal'
	message: string
	key?: ErrorKey
	params?: ErrorParams
}>

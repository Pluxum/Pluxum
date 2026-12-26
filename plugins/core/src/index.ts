import {
	noticeDetail,
	errorDetail,
	failure,
	failureOf,
	type EntityName,
	type ErrorArgs,
	type ErrorDetail,
	type ErrorKey,
	bodyLength,
	CORE_PERMISSION_NODES,
	corePermissionPolicy,
	deriveHandleBase,
	evaluatePolicies,
	formatThreadRef,
	GUEST,
	isEntityId,
	isForumAction,
	isImpliedRole,
	isNodeGuestEligible,
	isRecord,
	LOCALE_KEY_RE,
	outranks as outranksIn,
	pruneLocalizedMap,
	type CategoryI18n,
	type PermissionResolution,
	type RoleDto,
	type RoleId,
	type ScopedRole,
	type UserRolesDto,
	type ViewerCategoryDto,
	normalizePage,
	parseFloorNumber,
	parseThreadRef,
	parseUserRef,
	slugify,
	slugifyAsciiTitle,
	validateCategoryDescription,
	validateCategoryName,
	validateDisplayName,
	validateHandle,
	validatePostBody,
	validateSearchQuery,
	validateSlug,
	validateThreadTitle,
	type BodyFormat,
	type CategoryDto,
	type CategoryKind,
	type CategorySummaryDto,
	type FloorLocationDto,
	type PostHistoryDto,
	type CommunityDto,
	type PaletteCommandDto,
	type CategoryThreadsDto,
	type ForumError,
	type ForumErrorCode,
	type ForumNotification,
	type ForumResource,
	type PageDto,
	type PageRequest,
	type PostDto,
	type PreviewDto,
	type Principal,
	type RecentThreadDto,
	type RecentThreadsDto,
	type SearchHitDto,
	type SearchPageDto,
	type SearchRequest,
	type ThreadDetailDto,
	type ThreadDto,
	type ThreadKind,
	type UiSlotDto,
	type FooterDto,
	type SiteDto,
	type BrandAssetKind,
	type UserDto,
	type UserProfileDto,
	type AdminViewerDto,
} from '@pluxum/domain'
import {
	definePlugin,
	isUniqueViolation,
	type EntityExtensionContribution,
	type ExtendableEntity,
	type FooterLinkContribution,
	type ForumResult,
	type PaletteCommandContribution,
	type PermissionContribution,
	type PluginDatabase,
	type PostAdmitEvent,
	type PostAfterWriteEvent,
	type PostBeforeWriteEvent,
	type PostHookContribution,
	type ScreenedText,
	type UiSlotContribution,
	type UserRemovalContribution,
} from '@pluxum/sdk'
import { Result } from 'better-result'
import {
	and,
	asc,
	count,
	desc,
	eq,
	exists as hasRows,
	gt,
	gte,
	ilike,
	inArray,
	isNull,
	lt,
	lte,
	max,
	ne,
	or,
	sql,
	type SQL,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import {
	categories,
	coreTables,
	type CoreTables,
	postRevisions,
	posts,
	threads,
	userRoles,
	users,
} from './database.ts'
import {
	ContentRendererRegistry,
	type ContentRendererContribution,
	type RenderedBody,
} from './content.ts'
import {
	DtoTransformRegistry,
	EntityExtensionRegistry,
	UiSlotRegistry,
	type DtoTransformContribution,
} from './extensions.ts'
import { PostHookRegistry } from './hooks.ts'
import {
	ACTIVITY_WAIT_MAX_MS,
	ActivityBus,
	channelsOf,
	type BusChannel,
	type WaitOutcome,
} from './bus.ts'
import { digest, ForumCacheRegistry, type ForumCacheContribution } from './cache.ts'
import { FollowGraphRegistry, type FollowGraphContribution } from './follow-graph.ts'
import { forumApi, type ForumApi } from './forum-api.ts'
import {
	isCategoryListing,
	isCommunityListing,
	isRecentListing,
	type CategoryListing,
	type CommunityListing,
	type OpeningSource,
	type RecentListing,
	type ReplySource,
} from './listings.ts'
import {
	PermissionNodeRegistry,
	RoleStore,
	type CategoryMemberDto,
	type GrantBatchItem,
	type GrantChange,
	type PermissionGroup,
	type RoleDetail,
	type RoleInput,
	type RoleMemberDto,
	type RolePatch,
	type UserPermissionsDto,
} from './roles.ts'
import {
	AccountHooks,
	type AccountOwnerContribution,
	type SignInGuardContribution,
	type SignOutContribution,
	type SignOutReason,
} from './account-hooks.ts'
import { drawAvatar } from './avatar.ts'
import { BrandAssetStore, type BrandAsset, type BrandAssetMeta } from './brand.ts'
import { ForumCoreConfig } from './config.ts'
import { FooterLinkRegistry } from './footer.ts'
import { PaletteCommandRegistry } from './palette.ts'
import {
	NotificationChannelRegistry,
	type NotificationChannelContribution,
} from './notifications.ts'
import { PolicyRegistry, type PermissionPolicyContribution } from './policies.ts'
import {
	sanitizeSearchSnippet,
	SearchProviderRegistry,
	type SearchProviderContribution,
} from './search.ts'
import { GHOST_DISPLAY_NAME, GHOST_HANDLE, GHOST_SUBJECT, UserRemovalRegistry } from './removals.ts'

export type { ContentRendererContribution } from './content.ts'
export { GHOST_DISPLAY_NAME, GHOST_HANDLE, GHOST_SUBJECT } from './removals.ts'
export { ForumCoreConfig } from './config.ts'
export { BRAND_ASSET_RULES } from './brand.ts'
export {
	FOOTER_GROUP_MAX,
	FOOTER_LABEL_MAX,
	FOOTER_LINKS_MAX,
	FOOTER_NOTE_MAX,
	FOOTER_NOTES_MAX,
	isFooterHref,
} from './footer.ts'

/** A page of accounts for admin tooling (`listUsers`). */
export type UserListDto = Readonly<{
	items: ReadonlyArray<
		Readonly<{
			id: string
			handle: string
			displayName: string
			number: number
			createdAt: string
			roles: RoleId[]
			scopedRoles: ScopedRole[]
		}>
	>
	total: number
	page: number
	pageSize: number
}>
export type { DtoTransformContribution } from './extensions.ts'
export { ACTIVITY_WAIT_MAX_MS } from './bus.ts'
export type { BusChannel, WaitOutcome } from './bus.ts'
export { answeredAuthorOf } from './hooks.ts'
// Types a plugin meets through the `forum` service live in the SDK, for plugins outside this repository.
export type {
	EntityExtensionContribution,
	ExtendableEntity,
	FooterLinkContribution,
	ForumResult,
	PaletteCommandContribution,
	PaletteCommandInput,
	PostAdmitEvent,
	PostAdmitRejection,
	PostAfterWriteEvent,
	PostBeforeWriteEvent,
	PostHookContribution,
	PostHookRejection,
	PostHookRejectionCode,
	ScreenedText,
	UiSlotContribution,
	UserRemoval,
	UserRemovalContribution,
} from '@pluxum/sdk'
export type {
	AccountOwnerContribution,
	SignInGuardContribution,
	SignOutContribution,
	SignOutReason,
} from './account-hooks.ts'
export type { ForumCacheContribution } from './cache.ts'
export type { FollowGraphContribution, Followed } from './follow-graph.ts'
export type { NotificationChannelContribution } from './notifications.ts'
export type { PermissionPolicyContribution } from './policies.ts'
export type {
	SearchProviderContribution,
	SearchProviderHit,
	SearchProviderQuery,
	SearchProviderResult,
} from './search.ts'

/** How the cross-category thread list is ordered; see `listRecentThreads`. */
export type RecentSort = 'active' | 'new' | 'hot'
/** How busy a category is (see `categoryActivity`). */
export type CategoryActivity = Readonly<{
	categoryId: string
	/** Visible posts of the last 24 hours. */
	last24h: number
	/** Distinct authors who posted in the last 24 hours. */
	activeAuthors24h: number
	/**
	 * Trimmed daily average of visible posts over complete baseline days before the last 24 hours
	 * (up to 14 days, capped by category age); `null` when the category has less than one full
	 * baseline day.
	 */
	dailyAverage: number | null
}>
/** Which threads it lists: everything the viewer may see, or only what they follow. */
export type RecentScope = 'all' | 'following'
export type RecentThreadsFilter = Readonly<{ sort?: RecentSort; scope?: RecentScope }>

/** Which list `activitySince` checks, and the instant the reader's copy of it is current to. */
export type ActivityQuery = Readonly<{
	/** ISO 8601 instant; clients send the newest activity their page shows. */
	since: string
	/** A category's slug for its list; omitted for the overview feed. */
	categorySlug?: string
	sort?: Exclude<RecentSort, 'hot'>
	scope?: RecentScope
}>
export type ActivityCount = Readonly<{ count: number }>
export type ThreadActivity = Readonly<{ count: number; floor: number | null }>

/** Who an anonymous thread's notices say acted. */
const ANONYMOUS_ACTOR = '匿名成员'
/** Stands in for everyone in an anonymous thread while no plugin tells its members apart. */
const ANONYMOUS_USER: UserDto = {
	id: '00000000-0000-0000-0000-000000000000',
	handle: 'anonymous',
	displayName: ANONYMOUS_ACTOR,
}

/** The DTO with every person in it replaced by the anonymous stand-in. */
function withoutPeople<T extends ThreadDto | PostDto>(item: T): T {
	return Object.assign(
		{ ...item, author: ANONYMOUS_USER },
		'replyTo' in item && item.replyTo ? { replyTo: ANONYMOUS_USER } : {},
		'opening' in item && item.opening ? { opening: withoutPeople(item.opening) } : {},
		'latestReply' in item && item.latestReply
			? { latestReply: withoutPeople(item.latestReply) }
			: {},
	)
}

/** `activitySince` stops counting here; a client shows more as 「99+」. */
const ACTIVITY_COUNT_MAX = 100
/** Long polls held at once; past it they answer at once and the client polls on a timer. */
const ACTIVITY_WAITERS_MAX = 5_000
/** Of those, how many one account or address may hold, so nobody takes every place. */
const ACTIVITY_WAITERS_PER_SOURCE = 50
/** How long a count answers others who ask the same: about as long as woken polls are spread over. */
const SHARED_COUNT_MS = 500

/**
 * How a long poll waits: for more than `known`, at most `waitMs`, until `signal` aborts. `source`
 * (an account or address) is what the per-source limit counts.
 */
export type ActivityWait = Readonly<{
	known: number
	waitMs: number
	signal?: AbortSignal
	source?: string
}>

/** An ISO 8601 instant with a date, time and zone, or null for anything else. */
function parseInstant(value: string): Date | null {
	if (
		// PostgreSQL has no year 0.
		!/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
			value,
		)
	) {
		return null
	}
	const instant = new Date(value)
	return Number.isNaN(instant.getTime()) ? null : instant
}

/** `hot` only ranks threads with activity this recently, so old long threads do not stay on top. */
const HOT_WINDOW_DAYS = 30

/** The community panel counts posts this recent, and lists this many members in each of its lists. */
const ACTIVE_WINDOW_DAYS = 7
const COMMUNITY_LIST_SIZE = 5
/** Listings past this page are read fresh: few people go there, and keys stay bounded. */
const CACHED_PAGES = 3
/** Replies inside a floor that ride along with it on the thread page; the rest load on request. */
const REPLY_PREVIEW = 3
/** At most this many replies of the floor a link points into are shown along with it. */
const REPLY_EXPAND_MAX = 100
/** `categoryActivity` compares the last day with the average of this many days before it. */
const ACTIVITY_BASELINE_DAYS = 14
const DAY_MS = 86_400_000

/**
 * Trimmed daily average over complete baseline days:
 * - 0 days: `null` (too new for a baseline)
 * - 1–4 days: plain average
 * - 5–9 days: drop the highest 1 day
 * - 10–14 days: drop the highest 2 days
 */
export function trimmedDailyAverage(dailyCounts: readonly number[]): number | null {
	const days = dailyCounts.length
	if (days === 0) return null
	const trim = Math.floor(days / 5)
	const kept = dailyCounts.toSorted((a, b) => a - b).slice(0, days - trim)
	const total = kept.reduce((sum, n) => sum + n, 0)
	return total / kept.length
}
/** `threadActivityBetween` answers at most this many threads. */
const THREAD_ACTIVITY_MAX = 200
/** A category the reader wrote in this recently is one they know (`ThreadSpanActivity.familiar`). */
const FAMILIAR_WINDOW_DAYS = 90
/** What others did in one thread during a span of time, seen by one reader. */
export type ThreadSpanActivity = Readonly<{
	threadId: string
	categoryId: string
	/** The thread was started inside the span. */
	started: boolean
	/** The reader started the thread. */
	own: boolean
	/** The reader has a post in the thread. */
	joined: boolean
	newReplies: number
	/** New replies that answer a post of the reader's. */
	directReplies: number
	/** How many people wrote in it, its author included when it was started inside the span. */
	people: number
	/** Interaction points of the thread over its whole life. */
	engagement: number
	/** The first and the last of the new floors. */
	firstFloor: number
	lastFloor: number
	lastAt: string
	/** Why the reader may care: they follow who started it, or its category. */
	followed: 'author' | 'category' | null
	/** The reader wrote in its category lately. */
	familiar: boolean
}>

/** `getThreadSummaries` answers at most this many threads per call. */
export const THREAD_SUMMARIES_MAX = 100

export type CreateCategoryInput = Readonly<{
	name: string
	/** Derived from the name when omitted; required for names without ASCII letters or digits. */
	slug?: string
	description?: string
	i18n?: CategoryI18n
	position?: number
}>
export type UpdateCategoryInput = Readonly<{
	name?: string
	slug?: string
	description?: string
	i18n?: CategoryI18n
	position?: number
}>
/** Who posts anonymously: whether members may ask for it, and the categories where everyone does. */
type AnonymityPolicy = Readonly<{ allowsOptIn: () => boolean; category: (slug: string) => boolean }>

/** A staff action recorded by a feature plugin (e.g. revealing anonymous identities) for the moderation log. */
export type ModerationLogRecord = Readonly<{
	actorId: string
	action: string
	targetType: string
	targetId: string
	detail?: string | null
}>

/** Single private message returned to moderation only when the caller is a current conversation member. */
export type ReportableMessage = Readonly<{
	id: string
	authorId: string
	body: string
}>

/** A note goes to a `stream` category with an empty `title`. */
export type CreateThreadInput = Readonly<{
	categoryId: string
	title: string
	body: string
	anonymous?: boolean
}>
/**
 * `categoryId` moves the thread (its author or a moderator, if they may start threads there).
 * Moving a note to a board turns it into a topic and needs a `title`.
 */
export type UpdateThreadInput = Readonly<{
	title?: string
	pinned?: boolean
	locked?: boolean
	categoryId?: string
}>
/**
 * `parentId`: the post this one answers. Answering a reply inside a floor puts the new reply in
 * the same floor (one level only); answering the opening post is an ordinary reply.
 */
export type CreatePostInput = Readonly<{ threadId: string; body: string; parentId?: string }>
/** `expandFloor`: a top-level floor on the page whose replies are all included (a link into it). */
export type ThreadPageRequest = PageRequest & Readonly<{ expandFloor?: number }>
export type ProfilePageRequest = PageRequest & Readonly<{ kind?: ThreadKind }>
/**
 * `baseEditedAt`: the `editedAt` of the version the edit started from. When given and the post was
 * edited since, the edit is refused instead of overwriting the other one.
 */
export type UpdatePostInput = Readonly<{ body: string; baseEditedAt?: string | null }>
export type EnsureUserInput = Readonly<{
	subject: string
	displayName: string
	handleHint?: string
}>

export type UpdateProfileInput = Readonly<{ displayName?: string; handle?: string }>

/**
 * A post that exists and that the asking principal may see, as extension plugins need it: the
 * stable IDs to key their own rows by, and the facts permission checks take.
 */
export type PostLocation = Readonly<{
	postId: string
	threadId: string
	/** Canonical URL segment of the thread (`1001` or `1001-ascii-slug`). */
	threadRef: string
	/** 1-based floor number of the post inside its thread. */
	postNumber: number
	/** Whether it sits in a topic or a note. */
	threadKind: ThreadKind
	/** Author of the thread it belongs to. */
	threadAuthorId: string
	/** Title of that thread; empty for a note. */
	threadTitle: string
	authorId: string
	/** Source text as written. */
	body: string
	resource: ForumResource
}>

/** A thread an extension may act on: its stable ID and URL segment, and what permission checks take. */
export type ThreadLocation = Readonly<{
	threadId: string
	threadRef: string
	resource: ForumResource
}>

/** A visible post and its thread facts, for search index backfill. */
export type IndexablePost = Readonly<{
	postId: string
	threadId: string
	categoryId: string
	authorId: string
	opening: boolean
	threadTitle: string
	body: string
	createdAt: string
}>

// The query surface shared by read callbacks and transactions.
type Db = Pick<PluginDatabase<CoreTables>, 'select' | 'selectDistinct' | 'selectDistinctOn'>
type Transaction = Parameters<Parameters<PluginDatabase<CoreTables>['transaction']>[0]>[0]

const BUILT_IN_POLICY_ID = 'forum-core.roles'

const fail = <K extends ErrorKey>(
	code: ForumErrorCode,
	key: K,
	...args: ErrorArgs<K>
): Result<never, ForumError> => Result.err(failure(code, key, ...args))
const failDetail = (code: ForumErrorCode, detail: ErrorDetail): Result<never, ForumError> =>
	Result.err(failureOf(code, detail))
const notFound = (entity: EntityName) => fail('not_found', 'entity.not_found', { entity })
const invalid = (detail: ErrorDetail) => failDetail('invalid', detail)
const denied = (principal: Principal) =>
	principal.userId === null
		? fail('unauthenticated', 'auth.required')
		: fail('forbidden', 'permission.denied')

const author = { id: users.id, handle: users.handle, displayName: users.displayName }
/** A post's history shows at most this many earlier versions (the newest ones). */
const POST_HISTORY_MAX = 200
const replyToUsers = alias(users, 'reply_to_users')
/** The floor a post replies inside. */
const answeredPosts = alias(posts, 'answered_posts')
const replyTo = {
	id: replyToUsers.id,
	handle: replyToUsers.handle,
	displayName: replyToUsers.displayName,
}

/** What a `position` column holds. */
const POSITION_MAX = 2_147_483_647
const isPosition = (value: number) => Number.isSafeInteger(value) && Math.abs(value) <= POSITION_MAX

/** Whether `floor` can be a floor number at all (the column is a 32-bit integer). */
const isFloor = (floor: number) => parseFloorNumber(String(floor)) !== null

/** The thread a URL segment names, as a condition; null when it names none. */
function threadMatch(threadRef: string): SQL | null {
	const parsed = parseThreadRef(threadRef)
	if (!parsed) return null
	return parsed.kind === 'id' ? eq(threads.id, parsed.id) : eq(threads.number, parsed.number)
}

const kindOf = (category: CategoryKind): ThreadKind => (category === 'stream' ? 'note' : 'topic')

/** A user joined through a left join: all null when there is none. */
function userOrNull(
	row: Readonly<{ id: string | null; handle: string | null; displayName: string | null }> | null,
): UserDto | null {
	return row?.id && row.handle !== null && row.displayName !== null
		? { id: row.id, handle: row.handle, displayName: row.displayName }
		: null
}

type CategoryRow = typeof categories.$inferSelect
type ThreadRow = typeof threads.$inferSelect
type PostRow = typeof posts.$inferSelect

function validateCategoryI18n(
	input: unknown,
): { ok: true; value: CategoryI18n } | { ok: false; error: ErrorDetail } {
	if (typeof input !== 'object' || input === null || Array.isArray(input)) {
		return { ok: false, error: errorDetail('request.invalid') }
	}
	const entries = Object.entries(input)
	if (entries.length > 32) return { ok: false, error: errorDetail('request.invalid') }
	const out: Record<string, { name?: string; description?: string }> = {}
	for (const [locale, rawFields] of entries) {
		if (!LOCALE_KEY_RE.test(locale) || !isRecord(rawFields)) {
			return { ok: false, error: errorDetail('request.invalid') }
		}
		const fields = rawFields
		const cleaned: { name?: string; description?: string } = {}
		if (fields.name !== undefined) {
			if (typeof fields.name !== 'string')
				return { ok: false, error: errorDetail('request.invalid') }
			if (fields.name.trim() !== '') {
				const name = validateCategoryName(fields.name)
				if (!name.ok) return { ok: false, error: name.error }
				cleaned.name = name.value
			}
		}
		if (fields.description !== undefined) {
			if (typeof fields.description !== 'string') {
				return { ok: false, error: errorDetail('request.invalid') }
			}
			if (fields.description.trim() !== '') {
				const description = validateCategoryDescription(fields.description)
				if (!description.ok) return { ok: false, error: description.error }
				cleaned.description = description.value
			}
		}
		if (Object.keys(cleaned).length > 0) out[locale] = cleaned
	}
	return { ok: true, value: out }
}

function toCategoryDto(row: CategoryRow): CategoryDto {
	const i18n = pruneLocalizedMap(row.i18n)
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		description: row.description,
		...(i18n === undefined ? {} : { i18n }),
		position: row.position,
		kind: row.kind,
		threadCount: row.threadCount,
		postCount: row.postCount,
	}
}

function toThreadDto(row: ThreadRow, by: UserDto, category: CategoryKind): ThreadDto {
	return {
		id: row.id,
		number: row.number,
		slug: row.slug,
		ref: formatThreadRef(row.number, row.slug),
		categoryId: row.categoryId,
		kind: kindOf(category),
		title: row.title,
		author: { id: by.id, handle: by.handle, displayName: by.displayName },
		createdAt: row.createdAt.toISOString(),
		lastPostAt: row.lastPostAt.toISOString(),
		replyCount: row.replyCount,
		pinned: row.pinned,
		locked: row.locked,
		ext: {},
	}
}

/**
 * The forum's core domain: users and roles, categories, threads and posts, plus the registries
 * through which extension plugins contribute behaviour. It owns no HTTP routes; forum-api is the
 * ingress. Every operation takes the acting principal and enforces permissions itself.
 */
export class ForumCorePlugin extends definePlugin({
	id: 'core',
	provides: 'forum',
	config: ForumCoreConfig,
	database: coreTables,
}) {
	private brand?: BrandAssetStore

	private read<T>(fn: (db: Db) => Promise<T>): Promise<T> {
		return fn(this.ctx.db)
	}
	private readonly permissionPolicies = new PolicyRegistry()
	private readonly contentRenderers = new ContentRendererRegistry()
	private readonly entityExtensions = new EntityExtensionRegistry()
	private readonly dtoTransforms = new DtoTransformRegistry()
	private anonymityPolicy?: AnonymityPolicy
	private readonly moderationLoggers = new Map<
		string,
		(entry: ModerationLogRecord) => Promise<void>
	>()
	private messageLookup?: (
		principal: Principal,
		messageId: string,
	) => Promise<ReportableMessage | null>

	registerAnonymityPolicy(policy: AnonymityPolicy): () => void {
		this.anonymityPolicy = policy
		return () => {
			if (this.anonymityPolicy === policy) this.anonymityPolicy = undefined
		}
	}

	/** Registers a sink that persists staff actions from feature plugins into the moderation audit log. */
	registerModerationLogger(
		id: string,
		record: (entry: ModerationLogRecord) => Promise<void>,
	): () => void {
		this.moderationLoggers.set(id, record)
		return () => {
			if (this.moderationLoggers.get(id) === record) this.moderationLoggers.delete(id)
		}
	}

	/** Records a staff action to every active moderation log sink. */
	async recordModerationLog(entry: ModerationLogRecord): Promise<void> {
		for (const [id, record] of this.moderationLoggers) {
			try {
				// oxlint-disable-next-line no-await-in-loop -- typically a single sink.
				await record(entry)
			} catch (error) {
				this.ctx.log.error('moderation logger failed', {
					error,
					loggerId: id,
					action: entry.action,
				})
			}
		}
	}

	/** Registers the single-message membership lookup used when a member reports a private message. */
	registerMessageLookup(
		lookup: (principal: Principal, messageId: string) => Promise<ReportableMessage | null>,
	): () => void {
		this.messageLookup = lookup
		return () => {
			if (this.messageLookup === lookup) this.messageLookup = undefined
		}
	}

	/** Looks up one private message strictly for a current member of its conversation, never returning conversation context. */
	async lookupReportableMessage(
		principal: Principal,
		messageId: string,
	): Promise<ReportableMessage | null> {
		if (!this.messageLookup) return null
		return this.messageLookup(principal, messageId)
	}

	/**
	 * Marks threads anonymous for good. `categorySlugs`, when given, are all the categories where
	 * new threads are anonymous: their threads are marked too, and the categories remember it, so
	 * nobody posts there under their name while the anonymity plugin is stopped.
	 */
	async protectThreads(ids: readonly string[], categorySlugs?: readonly string[]): Promise<void> {
		await this.ctx.db.transaction(async (tx) => {
			if (categorySlugs !== undefined) {
				const isDefault =
					categorySlugs.length === 0
						? sql<boolean>`false`
						: sql<boolean>`${inArray(categories.slug, [...categorySlugs])}`
				await tx
					.update(categories)
					.set({ defaultAnonymous: isDefault })
					.where(sql`${categories.defaultAnonymous} is distinct from ${isDefault}`)
				await tx
					.update(threads)
					.set({ anonymous: true })
					.where(
						and(
							eq(threads.anonymous, false),
							inArray(
								threads.categoryId,
								tx
									.select({ id: categories.id })
									.from(categories)
									.where(eq(categories.defaultAnonymous, true)),
							),
						),
					)
			}
			if (ids.length > 0) {
				await tx
					.update(threads)
					.set({ anonymous: true })
					.where(and(eq(threads.anonymous, false), inArray(threads.id, [...ids])))
			}
		})
	}

	/** Whether new threads of a category are anonymous. */
	private isDefaultAnonymous(
		category: Readonly<{ slug: string; defaultAnonymous: boolean }>,
	): boolean {
		return category.defaultAnonymous || this.anonymityPolicy?.category(category.slug) === true
	}

	async anonymousThreadIds(ids: readonly string[]): Promise<Set<string>> {
		if (!ids.length) return new Set()
		const rows = await this.read((db) =>
			db
				.select({ id: threads.id })
				.from(threads)
				.where(and(inArray(threads.id, [...ids]), eq(threads.anonymous, true))),
		)
		return new Set(rows.map((row) => row.id))
	}

	/** Reconcile a committed scheduled publication after a worker restart, including soft deletes. */
	async scheduledPublication(
		id: string,
		kind: string,
	): Promise<{ threadId: string; postId: string } | null> {
		const [row] = await this.read((db) =>
			db
				.select({ threadId: posts.threadId, postId: posts.id })
				.from(posts)
				.where(
					kind === 'thread'
						? and(eq(posts.threadId, id), eq(posts.opening, true))
						: eq(posts.id, id),
				),
		)
		return row ?? null
	}
	private readonly uiSlotContributions = new UiSlotRegistry()
	private readonly footerLinks = new FooterLinkRegistry()
	private readonly paletteCommands = new PaletteCommandRegistry()
	private readonly postHooks = new PostHookRegistry()
	private readonly notificationChannels = new NotificationChannelRegistry()
	private readonly userRemovals = new UserRemovalRegistry()
	private readonly accountHooks = new AccountHooks()
	/** Ghost's user ID once it exists; it never changes after that. */
	private ghostId: string | undefined
	private readonly searchProviders = new SearchProviderRegistry()
	private readonly cache = new ForumCacheRegistry()
	private readonly followGraph = new FollowGraphRegistry()
	/** Bumped whenever the content renderer changes, so cached HTML of the old one is not served. */
	private renderGeneration = 0
	/** Permission nodes plugins declare; a change recompiles the role model. */
	private readonly permissionNodes = new PermissionNodeRegistry(() => this.roleStore?.recompile())
	/** Roles and their grants, compiled; `can` resolves against it. */
	private roleStore?: RoleStore
	/** Unregistered actions already warned about, so a typo logs once. */
	private readonly unknownActions = new Set<string>()
	/** Writes wake the long polls of the pages that show them; see `bus.ts`. */
	private readonly bus = new ActivityBus(ACTIVITY_WAITERS_MAX)

	/** Long polls each account or address holds now. */
	private readonly heldBySource = new Map<string, number>()
	/** New threads and replies so far; a count is only shared until the next one. */
	private writes = 0
	private counts = { writes: 0, byKey: new Map<string, Promise<unknown>>() }

	override async setup(): Promise<ForumApi> {
		// Uploaded brand images need durable files; a runtime without it keeps the built-in brand.
		try {
			this.brand = await BrandAssetStore.open(this.ctx.storage)
		} catch (error) {
			this.brand = undefined
			this.ctx.log.warn('brand uploads are unavailable: no durable file storage', { error })
		}
		this.permissionPolicies.register({ id: BUILT_IN_POLICY_ID, evaluate: corePermissionPolicy })
		this.permissionNodes.register({
			id: 'forum-core',
			label: '论坛核心',
			nodes: CORE_PERMISSION_NODES,
		})
		const store = new RoleStore(this.ctx.db, this.permissionNodes, (principal, action) =>
			this.can(principal, action),
		)
		// Before the first request: a check before the roles are read would know only defaults.
		await store.load()
		this.roleStore = store
		// A stopping core answers its long polls rather than leaving them to time out.
		this.ctx.onDispose(() => this.bus.close())
		// Site and footer settings are read per request; a saved change applies as is.
		this.ctx.onConfigChange(() => {})
		return forumApi(this)
	}

	// ── Permissions ─────────────────────────────────────────────────────────────────────────

	/**
	 * Adds a policy to the permission chain. Any policy may deny; at least one must allow.
	 * The returned disposer must be handed to the contributor's `ctx.onDispose` so the policy is
	 * withdrawn when that plugin stops. Throws on an invalid or duplicate ID.
	 */
	registerPermissionPolicy(contribution: PermissionPolicyContribution): () => void {
		return this.permissionPolicies.register(contribution)
	}

	/**
	 * Declares permission nodes while the contributor runs, so roles can hold them and `can` can
	 * ask about them. The returned disposer must be handed to the contributor's `ctx.onDispose`.
	 * Throws on an invalid or duplicate ID or node.
	 */
	registerPermissions(contribution: PermissionContribution): () => void {
		return this.permissionNodes.register(contribution)
	}

	/** The registered permission nodes, by contributing plugin. */
	permissionGroups(): PermissionGroup[] {
		return this.permissionNodes.list()
	}

	private get roles(): RoleStore {
		if (!this.roleStore) throw new Error('Forum roles are not loaded yet')
		return this.roleStore
	}

	/**
	 * Asks the policies whether the principal may take `action` (a core action or a registered
	 * node). A resource in a category has that category's overrides apply. An action nobody
	 * registered is refused (and logged once).
	 */
	can(principal: Principal, action: string, resource: ForumResource = {}): boolean {
		const store = this.roleStore
		if (!store) return false
		if (!isForumAction(action) && !this.permissionNodes.has(action)) {
			if (!this.unknownActions.has(action)) {
				this.unknownActions.add(action)
				this.ctx.log.warn('permission check on an unregistered node', { action })
			}
			return false
		}
		const categoryId = resource.categoryId ?? null
		const cache = new Map<string, boolean>()
		const guestAllowed = isNodeGuestEligible(store.model.nodes.get(action))
		return evaluatePolicies(this.permissionPolicies.policies(), {
			principal,
			action,
			resource,
			guestAllowed,
			has: (node) => {
				let held = cache.get(node)
				if (held === undefined) {
					held = store.resolve(principal, node, categoryId).value
					cache.set(node, held)
				}
				return held
			},
		})
	}

	/**
	 * Registered nodes the principal holds outside any category (policies included), for showing
	 * or hiding UI; each action is still checked when taken.
	 */
	permissionsOf(principal: Principal): string[] {
		const nodes = this.permissionNodes.nodes().map((def) => def.node)
		return nodes.filter((node) => this.can(principal, node))
	}

	/** Which grant decides `node` for the principal, for the admin page's check. */
	explainPermission(
		principal: Principal,
		node: string,
		categoryId: string | null = null,
		trace = false,
	): PermissionResolution {
		return this.roles.resolve(principal, node, categoryId, trace)
	}

	/** Whether `actor` stands strictly above `target` by their strongest roles. */
	outranks(actor: Principal, target: Principal): boolean {
		return outranksIn(this.roles.model, actor, target)
	}

	/** Whether the actor may change the account's roles and grants. */
	canManageUser(actor: Principal, target: Principal): boolean {
		return this.roles.canManageTarget(actor, target)
	}

	/** Every role, strongest first, as everyone may see it. */
	roleList(): RoleDto[] {
		return this.roles.list()
	}

	/** Distinct unexpired member counts per role. */
	roleMemberCounts(): Promise<Map<RoleId, number>> {
		return this.roles.memberCounts()
	}

	/** Unexpired scoped role assignment counts per category. */
	categoryScopedMemberCounts(): Promise<Map<string, number>> {
		return this.roles.categoryScopedMemberCounts()
	}

	/** Unexpired holders of one role (requires `roles.manage`). */
	roleMembers(principal: Principal, roleId: string): Promise<ForumResult<RoleMemberDto[]>> {
		return this.roles.roleMembers(principal, roleId)
	}

	/** Unexpired category-scoped role holders in one category (requires `roles.manage`). */
	categoryMembers(
		principal: Principal,
		categoryId: string,
	): Promise<ForumResult<CategoryMemberDto[]>> {
		return this.roles.categoryMembers(principal, categoryId)
	}

	/** Every role with inheritance and grants (requires `roles.manage`). */
	roleDetails(principal: Principal): ForumResult<RoleDetail[]> {
		if (!this.can(principal, 'roles.manage')) return denied(principal)
		return Result.ok(this.roles.details())
	}

	/** What the principal may change on the roles pages; `categoryIds` are the scopes to answer for. */
	roleReach(principal: Principal, categoryIds: readonly string[]): AdminViewerDto {
		return this.roles.reachOf(principal, categoryIds)
	}

	createRole(principal: Principal, input: RoleInput): Promise<ForumResult<RoleDetail>> {
		return this.roles.createRole(principal, input)
	}

	updateRole(
		principal: Principal,
		roleId: string,
		patch: RolePatch,
	): Promise<ForumResult<RoleDetail>> {
		return this.roles.updateRole(principal, roleId, patch)
	}

	deleteRole(principal: Principal, roleId: string): Promise<ForumResult<void>> {
		return this.roles.deleteRole(principal, roleId)
	}

	/** Sets (or with `value: null` removes) a grant of a role, globally or in one category. */
	setRoleGrant(
		principal: Principal,
		roleId: string,
		change: GrantChange,
	): Promise<ForumResult<RoleDetail>> {
		return this.roles.setRoleGrant(principal, roleId, change)
	}

	/** Applies many role grant changes in a single transaction. */
	setRoleGrantsBatch(
		principal: Principal,
		items: readonly GrantBatchItem[],
	): Promise<ForumResult<void>> {
		return this.roles.setRoleGrantsBatch(principal, items)
	}

	/** An account's assigned roles and own grants (requires `roles.manage`). */
	userPermissions(principal: Principal, userId: string): Promise<ForumResult<UserPermissionsDto>> {
		return this.roles.userPermissions(principal, userId)
	}

	/** An account's assigned roles and the ones the principal may give or take. */
	async userRoles(principal: Principal, userId: string): Promise<ForumResult<UserRolesDto>> {
		const held = await this.roles.userPermissions(principal, userId)
		if (held.isErr()) return held
		const target = await this.principalOf(userId)
		const canManage = this.canManageUser(principal, target)
		return Result.ok({
			roles: held.value.roles,
			assignable: canManage ? this.roles.assignableFor(principal) : [],
			canManage,
		})
	}

	/** Gives an account a role, lasting or until `expiresAt` (optionally scoped to `categoryId`); the principal must outrank both. */
	assignRole(
		principal: Principal,
		userId: string,
		roleId: string,
		expiresAt: string | null = null,
		categoryId: string | null = null,
	): Promise<ForumResult<void>> {
		return this.roles.assignRole(principal, userId, roleId, expiresAt, categoryId)
	}

	unassignRole(
		principal: Principal,
		userId: string,
		roleId: string,
		categoryId: string | null = null,
	): Promise<ForumResult<void>> {
		return this.roles.unassignRole(principal, userId, roleId, categoryId)
	}

	/** Sets (or removes) one of an account's own grants, optionally lapsing. */
	setUserGrant(
		principal: Principal,
		userId: string,
		change: GrantChange,
	): Promise<ForumResult<void>> {
		return this.roles.setUserGrant(principal, userId, change)
	}

	// ── Content ─────────────────────────────────────────────────────────────────────────────

	/**
	 * Installs the renderer that turns post source into HTML; the core filters its output against
	 * the forum's allowlist. Without one, posts are shown as plain text. The returned disposer must
	 * be handed to the contributor's `ctx.onDispose`. Throws on an invalid ID or when a renderer is
	 * already installed: one renderer serves the whole forum.
	 */
	registerContentRenderer(contribution: ContentRendererContribution): () => void {
		const dispose = this.contentRenderers.register(contribution)
		this.rendererChanged()
		let disposed = false
		return () => {
			if (disposed) return
			disposed = true
			dispose()
			this.rendererChanged()
		}
	}

	private rendererChanged(): void {
		this.renderGeneration += 1
		this.cache.clearRendered((error, cacheId) =>
			this.ctx.log.error('cache failed to drop rendered posts', { error, cacheId }),
		)
	}

	// ── Cache ───────────────────────────────────────────────────────────────────────────────

	/**
	 * Installs the cache the core keeps rendered posts and listings in (see `ForumCacheContribution`).
	 * Without one, everything is read fresh. The returned disposer must be handed to the
	 * contributor's `ctx.onDispose`. Throws on an invalid ID or when a cache is already installed.
	 */
	registerCache(contribution: ForumCacheContribution): () => void {
		return this.cache.register(contribution)
	}

	// ── Follows ─────────────────────────────────────────────────────────────────────────────

	/**
	 * Installs the follow graph the 「关注」 feed is built from (see `FollowGraphContribution`).
	 * Without one there is no such feed. The returned disposer must be handed to the contributor's
	 * `ctx.onDispose`. Throws on an invalid ID or when a graph is already installed.
	 */
	registerFollowGraph(contribution: FollowGraphContribution): () => void {
		return this.followGraph.register(contribution)
	}

	/**
	 * Whether the viewer has a 「关注」 feed (a graph is installed and they are signed in) and
	 * whether they follow anything yet.
	 */
	async followingOf(principal: Principal): Promise<Readonly<{ available: boolean; any: boolean }>> {
		if (principal.userId === null || this.followGraph.id() === null) {
			return { available: false, any: false }
		}
		const followed = await this.followedBy(principal.userId)
		return {
			available: true,
			any: followed !== null && followed.userIds.length + followed.categoryIds.length > 0,
		}
	}

	/** Whether `followerId` follows the person `targetId`; null while no follow graph is installed. */
	async followsUser(followerId: string, targetId: string): Promise<boolean | null> {
		if (this.followGraph.id() === null) return null
		const followed = await this.followedBy(followerId)
		return followed?.userIds.includes(targetId) ?? false
	}

	private followedBy(userId: string) {
		return this.followGraph.following(userId, (error, graphId) =>
			this.ctx.log.error('follow graph failed; the following feed is empty', {
				error,
				graphId,
			}),
		)
	}

	/** Drops every cached listing. Called after each write that changes what a listing shows. */
	private async listingsChanged(): Promise<void> {
		await this.cache.clearListings((error, cacheId) =>
			this.ctx.log.error('cache failed to drop listings; they may be stale until they expire', {
				error,
				cacheId,
			}),
		)
	}

	private cachedListing<V>(
		key: string,
		load: () => Promise<V>,
		parse: (value: unknown) => value is V,
	): Promise<V> {
		return this.cache.listing(key, load, parse, (error, cacheId) =>
			this.ctx.log.error('cache failed; reading the listing fresh', { error, cacheId, key }),
		)
	}

	/** How posts are rendered right now: `plain` while no renderer is installed. */
	contentFormat(): BodyFormat {
		return this.contentRenderers.format()
	}

	/** Renders a post body exactly as a saved post would be shown, without saving anything. */
	previewBody(source: string): ForumResult<PreviewDto> {
		const body = validatePostBody(source)
		if (!body.ok) return invalid(body.error)
		const rendered = this.contentRenderers.render(body.value, (error, rendererId) =>
			this.ctx.log.error('content renderer failed; previewing as plain text', {
				error,
				rendererId,
			}),
		)
		return Result.ok({ bodyHtml: rendered.html, bodyFormat: rendered.format })
	}

	// ── Extensions ──────────────────────────────────────────────────────────────────────────

	/**
	 * Lets an extension plugin attach its own data to every thread or post DTO under `ext[id]`.
	 * The extension keeps that data in its own tables and returns it for a whole page at once.
	 * The returned disposer must be handed to the contributor's `ctx.onDispose`. Throws on an invalid
	 * ID or when the ID is already registered for the same entity.
	 */
	registerEntityExtension(contribution: EntityExtensionContribution): () => void {
		return this.entityExtensions.register(contribution)
	}

	/**
	 * Registers a post-extension DTO transformer (e.g. masking author identities in anonymous
	 * threads). The returned disposer must be handed to `ctx.onDispose`.
	 */
	registerDtoTransform(contribution: DtoTransformContribution): () => void {
		return this.dtoTransforms.register(contribution)
	}

	/** Publishes a wakeup signal on `channels` for long-polling plugins (presence, live threads). */
	publishBus(channels: readonly BusChannel[]): void {
		this.bus.publish(channels)
	}

	/** Waits on `channels` until a message arrives, `timeoutMs` elapses, or `signal` aborts. */
	waitBus(
		channels: readonly BusChannel[],
		timeoutMs: number,
		signal?: AbortSignal,
	): Promise<WaitOutcome> {
		return this.bus.wait(channels, timeoutMs, signal)
	}

	/**
	 * Declares which frontend slots an extension fills while it runs. The returned disposer must be
	 * handed to the contributor's `ctx.onDispose`. Throws on an invalid or duplicate ID and on an
	 * unknown slot name.
	 */
	registerUiSlots(contribution: UiSlotContribution): () => void {
		return this.uiSlotContributions.register(contribution)
	}

	/** The slots filled by running extensions, in display order. */
	uiSlots(): UiSlotDto[] {
		return this.uiSlotContributions.list()
	}

	/**
	 * IDs of the running extensions that registered through `registerUiSlots`, with or without
	 * slots (`MetaDto.extensions`): the frontend serves an extension's pages only while it is here.
	 */
	runningExtensions(): string[] {
		return this.uiSlotContributions.ids()
	}

	/**
	 * Puts links in the site footer while the contributor runs: text links in a titled column
	 * and/or icon links. Plain data, so the plugin needs no frontend code. The returned disposer
	 * must be handed to the contributor's `ctx.onDispose`. Throws on an invalid or duplicate ID, an
	 * unsafe href (only forum paths and http(s) URLs), an unknown icon or an over-long label.
	 */
	registerFooterLinks(contribution: FooterLinkContribution): () => void {
		return this.footerLinks.register(contribution)
	}

	/**
	 * Puts commands in the command palette while the contributor runs: places to go, as plain
	 * data, so the plugin needs no frontend code. The returned disposer must be handed to the
	 * contributor's `ctx.onDispose`. Throws on an invalid or duplicate ID, an unsafe href (only
	 * forum paths and http(s) URLs), an invalid permission node or an over-long text.
	 */
	registerPaletteCommands(contribution: PaletteCommandContribution): () => void {
		return this.paletteCommands.register(contribution)
	}

	/** The palette commands running plugins offer the principal. */
	paletteCommandsFor(principal: Principal): PaletteCommandDto[] {
		return this.paletteCommands.list(principal, (node) => this.can(principal, node))
	}

	/** The site's name, blurbs and default theme from config, and the uploaded brand images. */
	site(): SiteDto {
		const brand = this.brand
		const { i18n: rawI18n, ...rest } = this.ctx.config.site
		const i18n = pruneLocalizedMap(rawI18n)
		return {
			...rest,
			...(i18n === undefined ? {} : { i18n }),
			brand: {
				logo: brand?.url('logo') ?? null,
				icon: brand?.url('icon') ?? null,
				social: brand?.url('social') ?? null,
			},
		}
	}

	/** An uploaded brand image with its sniffed type, or null when none was uploaded. */
	async brandAsset(kind: BrandAssetKind): Promise<BrandAsset | null> {
		return (await this.brand?.read(kind)) ?? null
	}

	/** What is uploaded for a kind (type, size, version), without reading the file. */
	brandAssetMeta(kind: BrandAssetKind): BrandAssetMeta | null {
		return this.brand?.describe(kind) ?? null
	}

	/** Replaces a brand image; returns why it was refused, or null once it is stored. */
	async setBrandAsset(kind: BrandAssetKind, bytes: Uint8Array): Promise<string | null> {
		if (!this.brand) return '这台服务器没有可写的持久存储，不能上传图片。'
		return this.brand.write(kind, bytes)
	}

	/** Goes back to the built-in image for a kind. */
	async removeBrandAsset(kind: BrandAssetKind): Promise<void> {
		await this.brand?.remove(kind)
	}

	/** The footer: what running plugins registered (see `registerFooterLinks`). */
	footer(): FooterDto {
		const notesI18n = this.footerLinks.notesI18n()
		return {
			...this.footerLinks.list(),
			notes: this.footerLinks.notes(),
			...(notesI18n === undefined ? {} : { notesI18n }),
			siteLinks: this.footerLinks.siteLinks(),
		}
	}

	/** The site owner's choice of who draws the replaceable components, from config. */
	replacements(): Readonly<Record<string, string | null>> {
		return this.ctx.config.replacements
	}

	/** How long a note's body may be (code points), from config. */
	noteBodyMax(): number {
		return this.ctx.config.social.noteBodyMax
	}

	/**
	 * The stream notes are posted to, when the viewer may see it, and whether they may post there.
	 * Null without one.
	 */
	async streamFor(
		principal: Principal,
	): Promise<Readonly<{ category: CategorySummaryDto; canPost: boolean }> | null> {
		const [row] = await this.read((db) =>
			db
				.select({
					id: categories.id,
					slug: categories.slug,
					name: categories.name,
					i18n: categories.i18n,
				})
				.from(categories)
				.where(eq(categories.kind, 'stream'))
				.orderBy(asc(categories.position), asc(categories.id))
				.limit(1),
		)
		if (!row || !this.can(principal, 'category.view', { categoryId: row.id })) return null
		const i18n = pruneLocalizedMap(row.i18n)
		return {
			category: {
				id: row.id,
				slug: row.slug,
				name: row.name,
				...(i18n === undefined ? {} : { i18n }),
			},
			canPost: this.can(principal, 'thread.create', { categoryId: row.id }),
		}
	}

	/**
	 * Privileged, for extensions that count interaction (likes, ...): adds `delta` points to a
	 * thread's engagement, which ranks it in "hot" along with its replies. Never goes below zero.
	 * The cached "hot" pages pick it up with the next write or when they expire.
	 */
	async adjustEngagement(threadId: string, delta: number): Promise<void> {
		if (!isEntityId(threadId) || !Number.isSafeInteger(delta) || delta === 0) return
		await this.ctx.db.transaction((tx) =>
			tx
				.update(threads)
				.set({ engagement: sql`greatest(0, ${threads.engagement} + ${delta})` })
				.where(eq(threads.id, threadId)),
		)
	}

	/**
	 * Registers pre-write checks and/or post-write listeners for threads and posts. The returned
	 * disposer must be handed to the contributor's `ctx.onDispose`. Throws on an invalid or duplicate
	 * ID and when neither `beforeWrite` nor `afterWrite` is given.
	 */
	registerPostHook(contribution: PostHookContribution): () => void {
		return this.postHooks.register(contribution)
	}

	/**
	 * Runs text a plugin is about to store (an annotation) through the write hooks as if it were a
	 * reply there: limits, banned words, link rules. The plugin checks its own permission first.
	 */
	async screenText(principal: Principal, text: ScreenedText): Promise<ForumResult<void>> {
		const refused =
			(await this.admit({ kind: 'post.create', principal })) ??
			this.beforeWrite({ kind: 'post.create', principal, parentId: null, ...text })
		return refused ? Result.err(refused) : Result.ok()
	}

	/**
	 * Registers a notification delivery channel (in-app inbox, email bridge, etc.). The returned
	 * disposer must be handed to the contributor's `ctx.onDispose`. Throws on an invalid or duplicate
	 * ID.
	 */
	registerNotificationChannel(contribution: NotificationChannelContribution): () => void {
		return this.notificationChannels.register(contribution)
	}

	/**
	 * Registers a plugin's part in removing an account (see `removeUser`). The returned disposer
	 * must be handed to the contributor's `ctx.onDispose`. Throws on an invalid or duplicate ID.
	 */
	registerUserRemoval(contribution: UserRemovalContribution): () => void {
		return this.userRemovals.register(contribution)
	}

	/**
	 * Delivers a notification through every running notification channel and returns the IDs of the
	 * channels that succeeded. A channel that fails or times out is logged and does not block the
	 * others.
	 */
	async deliverNotification(notification: ForumNotification): Promise<string[]> {
		let delivery = notification
		// Nobody reads Ghost's notifications.
		if (notification.recipientId === (await this.findGhostId())) return []
		// Nor one about a thread its reader may not see (a hidden category, or one closed later).
		const threadId = notification.threadId
		if (typeof threadId === 'string' && isEntityId(threadId)) {
			const [reader, found] = await Promise.all([
				this.principalOf(notification.recipientId),
				this.read((db) => this.findThread(db, threadId)),
			])
			if (!found || !this.can(reader, 'thread.view', this.threadResource(found.thread))) return []
			// Channels persist and forward the title separately from the actor DTO.
			if (found.thread.anonymous && notification.actor) {
				// Keep the notice's wording (and its translation) with the actor's name swapped out.
				const { titleKey, titleParams } = notification
				const reworded =
					titleKey !== undefined && titleParams !== undefined && 'actor' in titleParams
						? noticeDetail(titleKey, { ...titleParams, actor: ANONYMOUS_ACTOR })
						: null
				delivery = {
					...notification,
					actor: null,
					title: reworded?.title ?? '匿名主题有新动态',
					titleKey: reworded?.key,
					titleParams: reworded?.params,
				}
			}
		}
		return this.notificationChannels.deliver(delivery, (error, channelId) =>
			this.ctx.log.error('notification channel failed', {
				error,
				channelId,
				notificationId: notification.id,
			}),
		)
	}

	/**
	 * Installs the forum's search backend. The returned disposer must be handed to the
	 * contributor's `ctx.onDispose`. Throws on an invalid ID or when a search provider is already
	 * installed: one search provider serves the whole forum.
	 */
	registerSearchProvider(contribution: SearchProviderContribution): () => void {
		return this.searchProviders.register(contribution)
	}

	/** Whether a search provider is currently installed. */
	searchAvailable(): boolean {
		return this.searchProviders.available()
	}

	/**
	 * Searches visible posts through the installed search provider, narrows the scope to categories
	 * the principal may view, resolves author names and strips unsafe HTML from snippets.
	 */
	async search(principal: Principal, request: SearchRequest): Promise<ForumResult<SearchPageDto>> {
		if (!this.searchProviders.available()) return fail('unavailable', 'search.disabled')
		const query = validateSearchQuery(request.query)
		if (!query.ok) return invalid(query.error)
		if (request.categoryId !== undefined && !isEntityId(request.categoryId)) {
			return notFound('category')
		}
		let resolvedAuthorId: string | undefined
		if (request.authorId !== undefined) {
			const parsedAuthor = parseUserRef(request.authorId)
			if (!parsedAuthor) return notFound('user')
			if (parsedAuthor.kind === 'id') {
				resolvedAuthorId = parsedAuthor.id
			} else {
				const [foundAuthor] = await this.read((db) =>
					db.select({ id: users.id }).from(users).where(eq(users.handle, parsedAuthor.handle)),
				)
				if (!foundAuthor) return notFound('user')
				resolvedAuthorId = foundAuthor.id
			}
		}
		const { page, pageSize } = normalizePage(request)
		const visibleCategories = await this.listCategories(principal)
		const visibleIds = new Set(visibleCategories.map((category) => category.id))
		let categoryIds: string[]
		if (request.categoryId !== undefined) {
			if (!visibleIds.has(request.categoryId)) return notFound('category')
			categoryIds = [request.categoryId]
		} else {
			categoryIds = [...visibleIds]
		}
		if (categoryIds.length === 0) {
			return Result.ok({ items: [], page, pageSize, total: 0 })
		}
		const raw = await this.searchProviders.search(
			{
				query: query.value,
				categoryIds,
				authorId: resolvedAuthorId,
				threadsOnly: request.threadsOnly ?? false,
				page,
				pageSize,
			},
			(error, providerId) => this.ctx.log.error('search provider failed', { error, providerId }),
		)
		if (!raw) return fail('unavailable', 'search.unavailable')
		// The index follows writes and may lag behind them, so what the forum shows of a hit (and
		// whether it shows it) comes from the post as it is now.
		const live = await this.read(async (db) => {
			const ids = raw.items.map((hit) => hit.postId).filter(isEntityId)
			if (ids.length === 0) return []
			return db
				.select({
					postId: posts.id,
					postNumber: posts.number,
					opening: posts.opening,
					threadId: threads.id,
					number: threads.number,
					slug: threads.slug,
					categoryId: threads.categoryId,
					author,
				})
				.from(posts)
				.innerJoin(threads, eq(threads.id, posts.threadId))
				.innerJoin(users, eq(users.id, posts.authorId))
				.where(
					and(
						inArray(posts.id, ids),
						inArray(threads.categoryId, categoryIds),
						eq(threads.anonymous, false),
						isNull(posts.deletedAt),
						isNull(threads.deletedAt),
						resolvedAuthorId === undefined ? undefined : eq(posts.authorId, resolvedAuthorId),
					),
				)
		})
		const postsById = new Map(live.map((row) => [row.postId, row]))
		const authorsById = await this.extendedUsers(
			principal,
			live.map((row) => row.author),
		)
		const items: SearchHitDto[] = raw.items.flatMap((hit) => {
			const row = postsById.get(hit.postId)
			if (!row) return []
			return [
				{
					postId: row.postId,
					postNumber: row.postNumber,
					threadId: row.threadId,
					threadRef: formatThreadRef(row.number, row.slug),
					categoryId: row.categoryId,
					opening: row.opening,
					title: hit.title,
					snippetHtml: sanitizeSearchSnippet(hit.snippetHtml),
					author: authorsById.get(row.author.id) ?? row.author,
					createdAt: hit.createdAt,
				},
			]
		})
		// A dropped hit must not show in the total either: "0 results of 1" would confirm it exists.
		const total = Math.max(0, raw.total - (raw.items.length - items.length))
		return Result.ok({ items, page, pageSize, total })
	}

	/**
	 * For search index backfill: scans visible posts in ascending `postId` order so an indexer plugin
	 * can populate its own tables in batches without importing core tables. Posts in anonymous threads
	 * come with their real author, so they are left out unless the caller asks and shows no author.
	 */
	async listIndexablePosts(
		options: { afterPostId?: string; limit?: number; includeAnonymous?: boolean } = {},
	): Promise<IndexablePost[]> {
		const limit =
			Number.isSafeInteger(options.limit) && options.limit! >= 1
				? Math.min(options.limit!, 500)
				: 100
		const afterPostId =
			options.afterPostId !== undefined && isEntityId(options.afterPostId)
				? options.afterPostId
				: undefined
		const rows = await this.read((db) =>
			db
				.select({
					postId: posts.id,
					threadId: posts.threadId,
					categoryId: threads.categoryId,
					authorId: posts.authorId,
					opening: posts.opening,
					threadTitle: threads.title,
					body: posts.body,
					createdAt: posts.createdAt,
				})
				.from(posts)
				.innerJoin(threads, eq(threads.id, posts.threadId))
				.where(
					and(
						isNull(posts.deletedAt),
						isNull(threads.deletedAt),
						options.includeAnonymous === true ? undefined : eq(threads.anonymous, false),
						afterPostId === undefined ? undefined : gt(posts.id, afterPostId),
					),
				)
				.orderBy(asc(posts.id))
				.limit(limit),
		)
		return rows.map((row) => ({
			...row,
			createdAt: row.createdAt.toISOString(),
		}))
	}

	/**
	 * For extension plugins: confirms that a post exists, is not deleted and is visible to the
	 * principal, and returns what a permission check on it needs.
	 */
	async locatePost(principal: Principal, postId: string): Promise<ForumResult<PostLocation>> {
		if (!isEntityId(postId)) return notFound('post')
		const found = await this.read((db) => this.findPost(db, principal, postId))
		if (!found) return notFound('post')
		return Result.ok({
			postId: found.post.id,
			threadId: found.thread.id,
			threadRef: formatThreadRef(found.thread.number, found.thread.slug),
			postNumber: found.post.number,
			threadKind: kindOf(found.kind),
			threadAuthorId: found.thread.authorId,
			threadTitle: found.thread.title,
			authorId: found.post.authorId,
			body: found.post.body,
			resource: this.postResource(found.post, found.thread),
		})
	}

	/**
	 * For extension plugins: confirms that a thread exists, is not deleted and is visible to the
	 * principal, and returns what a permission check on it needs.
	 */
	async locateThread(principal: Principal, threadId: string): Promise<ForumResult<ThreadLocation>> {
		if (!isEntityId(threadId)) return notFound('thread')
		const found = await this.read((db) => this.findThread(db, threadId))
		if (!found || !this.can(principal, 'thread.view', this.threadResource(found.thread))) {
			return notFound('thread')
		}
		return Result.ok({
			threadId: found.thread.id,
			threadRef: formatThreadRef(found.thread.number, found.thread.slug),
			resource: this.threadResource(found.thread),
		})
	}

	/**
	 * For extension plugins: the post at floor `floor` of a thread (1 is the opening post), checked
	 * as `locatePost` checks it. What a link to `/t/<ref>/<floor>` names.
	 */
	async locateFloorPost(
		principal: Principal,
		threadRef: string,
		floor: number,
	): Promise<ForumResult<PostLocation>> {
		if (!parseThreadRef(threadRef)) return notFound('thread')
		if (!isFloor(floor)) return notFound('floor')
		const postId = await this.read(async (db) => {
			const found = await this.findThread(db, threadRef)
			if (!found) return null
			const [row] = await db
				.select({ id: posts.id })
				.from(posts)
				.where(and(eq(posts.threadId, found.thread.id), eq(posts.number, floor)))
			return row?.id ?? null
		})
		if (postId === null) return notFound('floor')
		return this.locatePost(principal, postId)
	}

	/**
	 * For extension plugins whose data depends on where a thread sits: the slug of each given
	 * thread's category, in one query. Deleted or unknown threads are left out. It answers for
	 * threads the caller already holds DTOs of, so it checks no visibility of its own.
	 */
	async threadCategorySlugs(threadIds: readonly string[]): Promise<Map<string, string>> {
		const ids = threadIds.filter((id) => isEntityId(id))
		if (ids.length === 0) return new Map()
		const rows = await this.read((db) =>
			db
				.select({ threadId: threads.id, slug: categories.slug })
				.from(threads)
				.innerJoin(categories, eq(categories.id, threads.categoryId))
				.where(and(inArray(threads.id, ids), isNull(threads.deletedAt))),
		)
		return new Map(rows.map((row) => [row.threadId, row.slug]))
	}

	// ── Users ───────────────────────────────────────────────────────────────────────────────

	/** Returns the account for an identity-provider subject, creating it on first sight. */
	async ensureUser(input: EnsureUserInput): Promise<ForumResult<UserDto>> {
		const subject = typeof input.subject === 'string' ? input.subject.trim() : ''
		if (!subject || subject.length > 255) return invalid(errorDetail('account.invalid_subject'))
		const displayName = validateDisplayName(input.displayName)
		if (!displayName.ok) return invalid(displayName.error)
		// A concurrent first login may claim the same handle (or subject) between our read and
		// write; the retry then sees that row and picks the next candidate or the existing account.
		for (let attempt = 1; ; attempt++) {
			try {
				// oxlint-disable-next-line no-await-in-loop -- retries are sequential on purpose.
				return await this.createOrFindUser(subject, displayName.value, input.handleHint)
			} catch (error) {
				if (attempt >= 3 || !isUniqueViolation(error)) throw error
			}
		}
	}

	private async createOrFindUser(
		subject: string,
		displayName: string,
		handleHint: string | undefined,
	): Promise<ForumResult<UserDto>> {
		let created = false
		const found = await this.ctx.db.transaction(async (tx) => {
			const [existing] = await tx.select(author).from(users).where(eq(users.subject, subject))
			if (existing) return Result.ok(existing)

			const tempHandle = `u-tmp-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
			const [inserted] = await tx
				.insert(users)
				.values({ subject, handle: tempHandle, displayName })
				.onConflictDoNothing({ target: users.subject })
				.returning({ id: users.id, number: users.number })

			if (inserted) {
				created = true
				const base = deriveHandleBase(handleHint ?? '') || deriveHandleBase(displayName)
				const rawCandidates =
					base === ''
						? [`u${inserted.number}`]
						: [base, `${base}-${inserted.number}`, `u${inserted.number}`]
				const candidates = rawCandidates.flatMap((candidate) => {
					const checked = validateHandle(candidate)
					return checked.ok && checked.value !== GHOST_HANDLE ? [checked.value] : []
				})
				const takenRows =
					candidates.length === 0
						? []
						: await tx
								.select({ handle: users.handle })
								.from(users)
								.where(inArray(users.handle, candidates))
				const taken = new Set(takenRows.map((row) => row.handle))
				const chosen =
					candidates.find((candidate) => !taken.has(candidate)) ?? `u${inserted.number}`
				await tx.update(users).set({ handle: chosen }).where(eq(users.id, inserted.id))
			}

			const [user] = await tx.select(author).from(users).where(eq(users.subject, subject))
			if (!user) throw new Error('User row is missing right after its upsert')
			return Result.ok(user)
		})
		// Draw and store the default avatar outside the transaction so native PNG rendering never
		// holds a PostgreSQL connection open.
		if (created) {
			const avatar = await this.drawnAvatar(found.value.id)
			if (avatar) {
				await this.ctx.db
					.update(users)
					.set({ avatar })
					.where(and(eq(users.id, found.value.id), isNull(users.avatar)))
			}
			// The community panel lists the newest members.
			await this.listingsChanged()
		}
		return found
	}

	/**
	 * The default picture (PNG) of an account, or null when it cannot be drawn. An account from
	 * before pictures were stored gets its own here. An ID without an account is drawn and not
	 * stored: the stand-ins in an anonymous thread have such IDs.
	 */
	async defaultAvatar(userId: string): Promise<Uint8Array<ArrayBuffer> | null> {
		if (!isEntityId(userId)) return null
		const id = userId.toLowerCase()
		const [row] = await this.read((db) =>
			db.select({ avatar: users.avatar }).from(users).where(eq(users.id, id)),
		)
		if (row?.avatar) return new Uint8Array(row.avatar)
		const avatar = await this.drawnAvatar(id)
		if (row && avatar) {
			await this.ctx.db
				.update(users)
				.set({ avatar })
				.where(and(eq(users.id, id), isNull(users.avatar)))
		}
		return avatar
	}

	/** A new drawing, or null: an account matters more than its picture. */
	private async drawnAvatar(userId: string): Promise<Uint8Array<ArrayBuffer> | null> {
		try {
			return await drawAvatar(userId)
		} catch (error) {
			this.ctx.log.warn('default avatar could not be drawn', { userId, error })
			return null
		}
	}

	/** The account of an identity-provider subject, or null when it has never logged in. */
	async findUserBySubject(subject: string): Promise<UserDto | null> {
		const [user] = await this.read((db) =>
			db.select(author).from(users).where(eq(users.subject, subject)),
		)
		return user ?? null
	}

	/** Privileged: the identity-provider subject of a user ID, or null if not found. */
	async findUserSubject(userId: string): Promise<string | null> {
		if (!isEntityId(userId)) return null
		const [row] = await this.read((db) =>
			db.select({ subject: users.subject }).from(users).where(eq(users.id, userId)),
		)
		return row?.subject ?? null
	}

	/** Subjects holding a permanent global `admin` role (for accounts anti-lockout checks). */
	async listGlobalAdminSubjects(): Promise<string[]> {
		const rows = await this.read((db) =>
			db
				.selectDistinct({ subject: users.subject })
				.from(userRoles)
				.innerJoin(users, eq(users.id, userRoles.userId))
				.where(
					and(
						eq(userRoles.role, 'admin'),
						isNull(userRoles.categoryId),
						isNull(userRoles.expiresAt),
					),
				),
		)
		return rows.map((row) => row.subject)
	}

	/**
	 * Privileged: records the address the identity provider vouches for (null: it shares none).
	 * The forum keeps no address of its own; this is what notification mail goes to.
	 */
	async setContactEmail(userId: string, email: string | null): Promise<void> {
		if (!isEntityId(userId)) return
		const value = email === null ? null : email.trim().slice(0, 254) || null
		await this.ctx.db.transaction((tx) =>
			tx
				.update(users)
				.set({ email: value })
				.where(and(eq(users.id, userId), sql`${users.email} is distinct from ${value}`)),
		)
	}

	/** Privileged: the account's contact address from its identity provider, if any. */
	async contactEmail(userId: string): Promise<string | null> {
		if (!isEntityId(userId)) return null
		const [row] = await this.read((db) =>
			db.select({ email: users.email }).from(users).where(eq(users.id, userId)),
		)
		return row?.email ?? null
	}

	/** Privileged: changes an account's display name; callers decide who may. */
	async renameUser(userId: string, displayName: string): Promise<ForumResult<UserDto>> {
		if (!isEntityId(userId)) return notFound('user')
		const name = validateDisplayName(displayName)
		if (!name.ok) return invalid(name.error)
		const [user] = await this.ctx.db.transaction((tx) =>
			tx
				.update(users)
				.set({ displayName: name.value })
				.where(eq(users.id, userId))
				.returning(author),
		)
		if (user) await this.listingsChanged()
		return user ? Result.ok(user) : notFound('user')
	}

	/**
	 * Privileged: removes an account the way GitHub does. Everything it authored (topics, notes,
	 * replies, edits) moves to the Ghost account (`/u/ghost`) and the account goes with its roles;
	 * then every plugin's removal handler runs (see `registerUserRemoval`). The last lasting admin
	 * stays. Callers end the account's sessions themselves.
	 */
	async removeUser(userId: string): Promise<ForumResult<void>> {
		if (!isEntityId(userId)) return notFound('user')
		const ghostId = await this.ensureGhost()
		if (userId === ghostId) return fail('forbidden', 'permission.denied')
		const removed = await this.ctx.db.transaction(async (tx): Promise<ForumResult<void>> => {
			// Held until the end, so the account cannot write anything new in the meantime.
			const [user] = await tx
				.select({ id: users.id })
				.from(users)
				.where(eq(users.id, userId))
				.for('update')
			if (!user) return notFound('user')
			if (await this.roles.isLastAdmin(tx, userId)) return fail('conflict', 'role.last_admin')
			await tx.update(threads).set({ authorId: ghostId }).where(eq(threads.authorId, userId))
			await tx.update(posts).set({ authorId: ghostId }).where(eq(posts.authorId, userId))
			await tx.update(posts).set({ replyToId: ghostId }).where(eq(posts.replyToId, userId))
			await tx
				.update(postRevisions)
				.set({ editorId: ghostId })
				.where(eq(postRevisions.editorId, userId))
			await tx.delete(users).where(eq(users.id, userId))
			return Result.ok()
		})
		if (removed.isErr()) return removed
		await this.userRemovals.run({ userId, ghostId }, (error, contributionId) =>
			this.ctx.log.error('user removal handler failed; its data about the user is left behind', {
				error,
				contributionId,
				userId,
			}),
		)
		await this.listingsChanged()
		return Result.ok()
	}

	/** Ghost's user ID, or null until the first account was removed. */
	async findGhostId(): Promise<string | null> {
		if (this.ghostId !== undefined) return this.ghostId
		const [row] = await this.read((db) =>
			db.select({ id: users.id }).from(users).where(eq(users.subject, GHOST_SUBJECT)),
		)
		if (row) this.ghostId = row.id
		return row?.id ?? null
	}

	/** Creates Ghost on first use: `ghost`, or `ghost-<number>` when an older account has that handle. */
	private async ensureGhost(): Promise<string> {
		const found = await this.findGhostId()
		if (found !== null) return found
		const id = await this.ctx.db.transaction(async (tx) => {
			const [taken] = await tx
				.select({ id: users.id })
				.from(users)
				.where(eq(users.handle, GHOST_HANDLE))
			const [row] = await tx
				.insert(users)
				.values({
					subject: GHOST_SUBJECT,
					handle: taken ? `${GHOST_HANDLE}-${crypto.randomUUID().slice(0, 8)}` : GHOST_HANDLE,
					displayName: GHOST_DISPLAY_NAME,
				})
				.onConflictDoNothing({ target: users.subject })
				.returning({ id: users.id })
			if (row) return row.id
			const [existing] = await tx
				.select({ id: users.id })
				.from(users)
				.where(eq(users.subject, GHOST_SUBJECT))
			if (!existing) throw new Error('Ghost is missing right after its upsert')
			return existing.id
		})
		this.ghostId = id
		return id
	}

	async getUser(userRef: string, viewer: Principal = GUEST): Promise<ForumResult<UserDto>> {
		const parsed = parseUserRef(userRef)
		if (!parsed) return notFound('user')
		const match = parsed.kind === 'id' ? eq(users.id, parsed.id) : eq(users.handle, parsed.handle)
		const [user] = await this.read((db) => db.select(author).from(users).where(match))
		if (!user) return notFound('user')
		const enriched = await this.extendedUsers(viewer, [user])
		return Result.ok(enriched.get(user.id) ?? user)
	}

	/** Look up a user by exact lowercase handle; null when missing. */
	async findUserByHandle(handle: string): Promise<UserDto | null> {
		if (!handle) return null
		const [row] = await this.read((db) =>
			db.select(author).from(users).where(eq(users.handle, handle.toLowerCase())),
		)
		return row ?? null
	}

	/**
	 * Activity counts for a user (used by trust-level and profile summaries). Anonymous threads do
	 * not count: a number going up as one appears would name its author.
	 */
	async userActivityStats(
		userId: string,
	): Promise<Readonly<{ postCount: number; threadCount: number; createdAt: string }> | null> {
		if (!isEntityId(userId)) return null
		return this.read(async (db) => {
			const [account] = await db
				.select({ id: users.id, createdAt: users.createdAt })
				.from(users)
				.where(eq(users.id, userId))
			if (!account) return null
			const [threadRow] = await db
				.select({ value: count() })
				.from(threads)
				.where(
					and(
						eq(threads.authorId, userId),
						eq(threads.anonymous, false),
						isNull(threads.deletedAt),
					),
				)
			const [postRow] = await db
				.select({ value: count() })
				.from(posts)
				.innerJoin(threads, eq(threads.id, posts.threadId))
				.where(
					and(
						eq(posts.authorId, userId),
						eq(threads.anonymous, false),
						isNull(posts.deletedAt),
						isNull(threads.deletedAt),
					),
				)
			return {
				postCount: postRow?.value ?? 0,
				threadCount: threadRow?.value ?? 0,
				createdAt: account.createdAt.toISOString(),
			}
		})
	}

	/** Every non-Ghost user who has a verified email address on record (for email digests). */
	async listEmailableUsers(): Promise<
		Array<
			Readonly<{
				id: string
				handle: string
				displayName: string
				email: string
				createdAt: Date
			}>
		>
	> {
		const rows = await this.read((db) =>
			db
				.select({
					id: users.id,
					handle: users.handle,
					displayName: users.displayName,
					email: users.email,
					createdAt: users.createdAt,
				})
				.from(users)
				.where(
					and(
						ne(users.subject, GHOST_SUBJECT),
						sql`${users.email} is not null and ${users.email} <> ''`,
					),
				),
		)
		return rows.flatMap((row) =>
			row.email === null || row.email === '' ? [] : [{ ...row, email: row.email }],
		)
	}

	/**
	 * Visible posts in a thread with floor strictly greater than `afterFloor`, oldest first.
	 * Used by live-stream polling to append arriving replies.
	 */
	async listPostsSince(
		principal: Principal,
		threadRef: string,
		afterFloor: number,
		limit = 50,
	): Promise<ForumResult<PostDto[]>> {
		if (!parseThreadRef(threadRef)) return notFound('thread')
		const capped = Math.min(Math.max(1, Math.trunc(limit)), 100)
		const read = await this.read(async (db) => {
			const found = await this.findThread(db, threadRef)
			if (!found || !this.can(principal, 'thread.view', this.threadResource(found.thread))) {
				return null
			}
			const rows = await db
				.select({ post: posts, author, replyTo })
				.from(posts)
				.innerJoin(users, eq(users.id, posts.authorId))
				.leftJoin(replyToUsers, eq(replyToUsers.id, posts.replyToId))
				.where(
					and(
						eq(posts.threadId, found.thread.id),
						gt(posts.number, afterFloor),
						isNull(posts.deletedAt),
					),
				)
				.orderBy(asc(posts.number))
				.limit(capped)
			return rows.map((row) =>
				this.toPostDto(principal, row.post, row.author, found.thread, userOrNull(row.replyTo)),
			)
		})
		if (read === null) return notFound('thread')
		return Result.ok(await this.extended('post', principal, read))
	}

	/**
	 * What other people wrote between two instants, one entry per thread the reader may see: plain
	 * facts for a recap to rank (forum-digest), with no words of the posts. Counts leave the
	 * reader's own posts out. At most `THREAD_ACTIVITY_MAX` threads, those the reader wrote in first.
	 * Empty for guests.
	 */
	async threadActivityBetween(
		principal: Principal,
		since: Date,
		until: Date,
	): Promise<ThreadSpanActivity[]> {
		const userId = principal.userId
		if (userId === null || since >= until) return []
		const visibleIds = (await this.visibleCategories(principal)).map((category) => category.id)
		if (visibleIds.length === 0) return []
		const followed = await this.followedBy(userId)
		const followedPeople = new Set(followed?.userIds)
		const followedCategories = new Set(followed?.categoryIds)
		const familiarSince = new Date(until.getTime() - FAMILIAR_WINDOW_DAYS * DAY_MS)
		const [rows, familiar] = await this.read((db) => {
			const joined = sql<boolean>`exists (select 1 from ${posts} as mine where mine.thread_id = ${threads.id} and mine.author_id = ${userId} and mine.deleted_at is null)`
			const replies = sql<number>`count(*) filter (where not ${posts.opening})::int`
			const directReplies = sql<number>`count(*) filter (where ${posts.replyToId} = ${userId} or ${answeredPosts.authorId} = ${userId})::int`
			const followedAuthorCond =
				followedPeople.size > 0
					? and(eq(threads.anonymous, false), inArray(threads.authorId, [...followedPeople]))
					: undefined
			const followedCategoryCond =
				followedCategories.size > 0
					? inArray(threads.categoryId, [...followedCategories])
					: undefined
			const followedAny =
				followedAuthorCond && followedCategoryCond
					? or(followedAuthorCond, followedCategoryCond)
					: (followedAuthorCond ?? followedCategoryCond)
			const followedNew =
				followedAny !== undefined
					? sql<boolean>`(${threads.createdAt} > ${since} and (${followedAny}))`
					: undefined
			const order = [
				desc(joined),
				desc(directReplies),
				...(followedNew === undefined ? [] : [desc(followedNew)]),
				desc(replies),
				desc(threads.id),
			]
			return Promise.all([
				db
					.select({
						threadId: threads.id,
						categoryId: threads.categoryId,
						authorId: threads.authorId,
						anonymous: threads.anonymous,
						createdAt: threads.createdAt,
						engagement: threads.engagement,
						joined,
						newReplies: replies,
						people: sql<number>`count(distinct ${posts.authorId})::int`,
						directReplies,
						firstFloor: sql<number>`min(${posts.number})::int`,
						lastFloor: sql<number>`max(${posts.number})::int`,
						lastAt: max(posts.createdAt),
					})
					.from(posts)
					.innerJoin(threads, eq(threads.id, posts.threadId))
					.leftJoin(answeredPosts, eq(answeredPosts.id, posts.parentId))
					.where(
						and(
							inArray(threads.categoryId, visibleIds),
							isNull(threads.deletedAt),
							isNull(posts.deletedAt),
							gt(posts.createdAt, since),
							lte(posts.createdAt, until),
							ne(posts.authorId, userId),
						),
					)
					.groupBy(threads.id)
					.orderBy(...order)
					.limit(THREAD_ACTIVITY_MAX),
				db
					.selectDistinct({ categoryId: threads.categoryId })
					.from(posts)
					.innerJoin(threads, eq(threads.id, posts.threadId))
					.where(
						and(
							eq(posts.authorId, userId),
							isNull(posts.deletedAt),
							gt(posts.createdAt, familiarSince),
						),
					),
			])
		})
		const familiarIds = new Set(familiar.map((row) => row.categoryId))
		return rows.map((row) => ({
			threadId: row.threadId,
			categoryId: row.categoryId,
			started: row.createdAt > since,
			own: row.authorId === userId,
			joined: row.joined,
			newReplies: row.newReplies,
			directReplies: row.directReplies,
			people: row.people,
			engagement: row.engagement,
			firstFloor: row.firstFloor,
			lastFloor: row.lastFloor,
			lastAt: (row.lastAt ?? until).toISOString(),
			// Never for an anonymous thread: that it is there would tell who wrote it.
			followed:
				!row.anonymous && followedPeople.has(row.authorId)
					? 'author'
					: followedCategories.has(row.categoryId)
						? 'category'
						: null,
			familiar: familiarIds.has(row.categoryId),
		}))
	}

	/** Public posts written by `userId` in guest-visible categories (for ActivityPub outbox). */
	async listRecentPublicPostsByUser(
		userId: string,
		limit = 20,
	): Promise<
		Array<
			Readonly<{
				postId: string
				threadId: string
				threadRef: string
				threadTitle: string
				body: string
				bodyHtml: string
				createdAt: string
			}>
		>
	> {
		if (!isEntityId(userId)) return []
		const publicCats = (await this.visibleCategories(GUEST)).map((c) => c.id)
		if (publicCats.length === 0) return []
		const capped = Math.min(Math.max(1, limit), 50)
		const rows = await this.read((db) =>
			db
				.select({
					postId: posts.id,
					threadId: threads.id,
					number: threads.number,
					slug: threads.slug,
					title: threads.title,
					body: posts.body,
					createdAt: posts.createdAt,
				})
				.from(posts)
				.innerJoin(threads, eq(threads.id, posts.threadId))
				.where(
					and(
						eq(posts.authorId, userId),
						inArray(threads.categoryId, publicCats),
						eq(threads.anonymous, false),
						isNull(posts.deletedAt),
						isNull(threads.deletedAt),
					),
				)
				.orderBy(desc(posts.createdAt))
				.limit(capped),
		)
		return rows.map((row) => ({
			postId: row.postId,
			threadId: row.threadId,
			threadRef: formatThreadRef(row.number, row.slug),
			threadTitle: row.title,
			body: row.body,
			bodyHtml: this.renderBody(row.body, row.postId).html,
			createdAt: row.createdAt.toISOString(),
		}))
	}

	/** Internal snapshot of a post for background lifecycle plugins (e.g. time capsules). */
	async postSnapshot(postId: string): Promise<Readonly<{
		postId: string
		threadId: string
		threadRef: string
		threadTitle: string
		categoryId: string
		authorId: string
		body: string
		opening: boolean
		/** Its thread hides who wrote in it: `authorId` must not reach anyone else. */
		anonymous: boolean
	}> | null> {
		if (!isEntityId(postId)) return null
		const [row] = await this.read((db) =>
			db
				.select({
					postId: posts.id,
					threadId: threads.id,
					number: threads.number,
					slug: threads.slug,
					threadTitle: threads.title,
					categoryId: threads.categoryId,
					authorId: posts.authorId,
					body: posts.body,
					opening: posts.opening,
					anonymous: threads.anonymous,
				})
				.from(posts)
				.innerJoin(threads, eq(threads.id, posts.threadId))
				.where(and(eq(posts.id, postId), isNull(posts.deletedAt), isNull(threads.deletedAt))),
		)
		if (!row) return null
		return {
			postId: row.postId,
			threadId: row.threadId,
			threadRef: formatThreadRef(row.number, row.slug),
			threadTitle: row.threadTitle,
			categoryId: row.categoryId,
			authorId: row.authorId,
			body: row.body,
			opening: row.opening,
			anonymous: row.anonymous,
		}
	}

	/** Internal thread opening post lookup by threadId. */
	async openingPostIdOf(threadId: string): Promise<string | null> {
		if (!isEntityId(threadId)) return null
		const [row] = await this.read((db) =>
			db
				.select({ id: posts.id })
				.from(posts)
				.where(and(eq(posts.threadId, threadId), eq(posts.opening, true), isNull(posts.deletedAt))),
		)
		return row?.id ?? null
	}

	/** Post IDs authored by `userId` in visible threads, anonymous ones left out (reaction counts). */
	async postIdsByAuthor(userId: string): Promise<string[]> {
		if (!isEntityId(userId)) return []
		const rows = await this.read((db) =>
			db
				.select({ id: posts.id })
				.from(posts)
				.innerJoin(threads, eq(threads.id, posts.threadId))
				.where(
					and(
						eq(posts.authorId, userId),
						eq(threads.anonymous, false),
						isNull(posts.deletedAt),
						isNull(threads.deletedAt),
					),
				),
		)
		return rows.map((row) => row.id)
	}

	/** Changes a user's profile (`user.edit` on that user: the user themselves or an admin). */
	async updateProfile(
		principal: Principal,
		userRef: string,
		input: UpdateProfileInput,
	): Promise<ForumResult<UserDto>> {
		const parsed = parseUserRef(userRef)
		if (!parsed) return notFound('user')
		const patch: Partial<Pick<typeof users.$inferInsert, 'displayName' | 'handle'>> = {}
		if (input.displayName !== undefined) {
			const name = validateDisplayName(input.displayName)
			if (!name.ok) return invalid(name.error)
			patch.displayName = name.value
		}
		if (input.handle !== undefined) {
			const handle = validateHandle(input.handle)
			if (!handle.ok) return invalid(handle.error)
			patch.handle = handle.value
		}

		// Read before the transaction: a read inside it would wait on the transaction's connection.
		const ghostId = await this.findGhostId()
		const updated = await this.ctx.db
			.transaction(async (tx): Promise<ForumResult<UserDto>> => {
				const match =
					parsed.kind === 'id' ? eq(users.id, parsed.id) : eq(users.handle, parsed.handle)
				const [current] = await tx.select(author).from(users).where(match)
				if (!current) return notFound('user')
				if (!this.can(principal, 'user.edit', { userId: current.id })) return denied(principal)
				if (current.id === ghostId) return fail('forbidden', 'permission.denied')
				if (Object.keys(patch).length === 0) return Result.ok(current)
				if (patch.handle !== undefined && patch.handle !== current.handle) {
					if (patch.handle === GHOST_HANDLE) return fail('conflict', 'handle.taken')
					const [taken] = await tx
						.select({ id: users.id })
						.from(users)
						.where(eq(users.handle, patch.handle))
					if (taken) return fail('conflict', 'handle.taken')
				}
				const [row] = await tx
					.update(users)
					.set(patch)
					.where(eq(users.id, current.id))
					.returning(author)
				return row ? Result.ok(row) : notFound('user')
			})
			// Another account took the handle between the check above and the write.
			.catch((error: unknown) => {
				if (isUniqueViolation(error)) return fail('conflict', 'handle.taken')
				throw error
			})
		if (updated.isErr()) return updated
		// Listings show authors' names.
		await this.listingsChanged()
		const enriched = await this.extendedUsers(principal, [updated.value])
		return Result.ok(enriched.get(updated.value.id) ?? updated.value)
	}

	/**
	 * Public profile of a user together with one page of their visible topics, or of their notes
	 * with `kind: 'note'`.
	 */
	async getUserProfile(
		principal: Principal,
		userRef: string,
		paging: ProfilePageRequest = {},
	): Promise<ForumResult<UserProfileDto>> {
		const parsed = parseUserRef(userRef)
		if (!parsed) return notFound('user')
		const { page, pageSize } = normalizePage(paging)
		const wanted: ThreadKind = paging.kind === 'note' ? 'note' : 'topic'
		const visibleCategories = await this.listCategories(principal)
		const visibleCategoryIds = visibleCategories.map((category) => category.id)
		const kindIds = (kind: CategoryKind) =>
			visibleCategories.filter((category) => category.kind === kind).map(({ id }) => id)
		const boardIds = kindIds('board')
		const streamIds = kindIds('stream')

		const read = await this.read(async (db) => {
			const match = parsed.kind === 'id' ? eq(users.id, parsed.id) : eq(users.handle, parsed.handle)
			const [account] = await db
				.select({
					id: users.id,
					handle: users.handle,
					displayName: users.displayName,
					createdAt: users.createdAt,
				})
				.from(users)
				.where(match)
			if (!account) return null

			if (visibleCategoryIds.length === 0) {
				return {
					account,
					threadCount: 0,
					noteCount: 0,
					postCount: 0,
					threadRows: [] as ThreadRow[],
					openings: [] as OpeningSource[],
				}
			}

			const threadsIn = (ids: readonly string[]) =>
				and(
					eq(threads.authorId, account.id),
					eq(threads.anonymous, false),
					isNull(threads.deletedAt),
					ids.length === 0 ? sql`false` : inArray(threads.categoryId, [...ids]),
				)
			const [threadTotal] = await db
				.select({ value: count() })
				.from(threads)
				.where(threadsIn(boardIds))
			const [noteTotal] = await db
				.select({ value: count() })
				.from(threads)
				.where(threadsIn(streamIds))
			const [postTotal] = await db
				.select({ value: count() })
				.from(posts)
				.innerJoin(threads, eq(threads.id, posts.threadId))
				.where(
					and(
						eq(posts.authorId, account.id),
						eq(threads.anonymous, false),
						isNull(posts.deletedAt),
						isNull(threads.deletedAt),
						inArray(threads.categoryId, visibleCategoryIds),
					),
				)
			const threadRows = await db
				.select()
				.from(threads)
				.where(threadsIn(wanted === 'note' ? streamIds : boardIds))
				.orderBy(desc(threads.createdAt), desc(threads.id))
				.limit(pageSize)
				.offset((page - 1) * pageSize)
			const openings =
				wanted === 'note'
					? await this.openingsOf(
							db,
							threadRows.map((row) => row.id),
						)
					: []

			return {
				account,
				threadCount: threadTotal?.value ?? 0,
				noteCount: noteTotal?.value ?? 0,
				postCount: postTotal?.value ?? 0,
				threadRows,
				openings,
			}
		})
		if (!read) return notFound('user')
		const roles = this.roles.ordered([
			'member',
			...((await this.roles.rolesOf([read.account.id])).get(read.account.id) ?? []),
		])

		const baseUser: UserDto = {
			id: read.account.id,
			handle: read.account.handle,
			displayName: read.account.displayName,
		}
		const rawThreads = read.threadRows.map((row) =>
			toThreadDto(row, baseUser, wanted === 'note' ? 'stream' : 'board'),
		)
		const [usersById, extendedThreads] = await Promise.all([
			this.extendedUsers(principal, [baseUser]),
			this.withOpenings(principal, rawThreads, read.openings).then((list) =>
				this.extended('thread', principal, list),
			),
		])
		const user = usersById.get(baseUser.id) ?? baseUser
		const ghost = user.id === (await this.findGhostId())
		if (ghost) {
			// Ghost is a name, not a member: what it holds stays in the threads, not on a page.
			return Result.ok({
				user,
				roles,
				createdAt: read.account.createdAt.toISOString(),
				threadCount: 0,
				noteCount: 0,
				postCount: 0,
				threads: { items: [], page, pageSize, total: 0 },
				can: { edit: false },
				ext: {},
				ghost,
			})
		}

		return Result.ok({
			user,
			roles,
			createdAt: read.account.createdAt.toISOString(),
			threadCount: read.threadCount,
			noteCount: read.noteCount,
			postCount: read.postCount,
			threads: {
				items: extendedThreads,
				page,
				pageSize,
				total: wanted === 'note' ? read.noteCount : read.threadCount,
			},
			can: { edit: this.can(principal, 'user.edit', { userId: user.id }) },
			ext: user.ext ?? {},
			ghost,
		})
	}

	/**
	 * Resolves who a user ID acts as: every existing account is a `member`, plus its unexpired
	 * roles and own grants. A null or unknown ID is a guest.
	 */
	async principalOf(userId: string | null): Promise<Principal> {
		if (!isEntityId(userId)) return GUEST
		const principal = await this.roles.principalOf(userId)
		if (!principal) return GUEST
		const ownerId = this.accountHooks.ownerOf(userId)
		return ownerId === null ? principal : { ...principal, ownerId }
	}

	/** Names a source of bot owners; `principalOf` puts the owner on the bot's principal. */
	registerAccountOwners(contribution: AccountOwnerContribution): () => void {
		return this.accountHooks.owners.register(contribution)
	}

	/** Registers a check that may keep an account from signing in (see `signInRefusal`). */
	registerSignInGuard(contribution: SignInGuardContribution): () => void {
		return this.accountHooks.signIn.register(contribution)
	}

	/** Registers what to clean up when every session of an account ended (`signedOutEverywhere`). */
	registerSignOut(contribution: SignOutContribution): () => void {
		return this.accountHooks.signOut.register(contribution)
	}

	/** Why the account may not sign in right now, or null. Asked before a session opens. */
	signInRefusal(userId: string): Promise<ForumError | null> {
		return this.accountHooks.refusal(userId, (error, contributionId) =>
			this.ctx.log.error('sign-in guard failed; continuing without it', { error, contributionId }),
		)
	}

	/** Privileged, for whoever ended every session of an account: runs the `registerSignOut` handlers. */
	signedOutEverywhere(userId: string, reason: SignOutReason): Promise<void> {
		return this.accountHooks.signedOut(userId, reason, (error, contributionId) =>
			this.ctx.log.error('sign-out handler failed', { error, contributionId, userId }),
		)
	}

	/**
	 * Privileged, for admin tooling: one page of accounts, newest first, with their assigned roles.
	 * `query` matches a handle or display name (case-insensitive substring).
	 */
	async listUsers(
		input: Readonly<{ query?: string; page?: number; pageSize?: number; roleId?: string }> = {},
	): Promise<UserListDto> {
		const { page, pageSize } = normalizePage(input)
		const roles = this.roles
		const query = input.query?.trim().slice(0, 64) ?? ''
		const roleId = input.roleId?.trim() ?? ''
		const pattern = `%${query.replaceAll(/[\\%_]/g, (char) => `\\${char}`)}%`
		const now = new Date()
		const read = await this.read(async (db) => {
			const where = and(
				ne(users.subject, GHOST_SUBJECT),
				query === ''
					? undefined
					: or(ilike(users.handle, pattern), ilike(users.displayName, pattern)),
				roleId !== '' && !isImpliedRole(roleId)
					? hasRows(
							db
								.select({ id: userRoles.id })
								.from(userRoles)
								.where(
									and(
										eq(userRoles.userId, users.id),
										eq(userRoles.role, roleId),
										or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
									),
								),
						)
					: undefined,
			)
			const [totalRow] = await db.select({ value: count() }).from(users).where(where)
			const rows = await db
				.select({ ...author, number: users.number, createdAt: users.createdAt })
				.from(users)
				.where(where)
				.orderBy(desc(users.number))
				.limit(pageSize)
				.offset((page - 1) * pageSize)
			return {
				items: rows.map((row) => ({
					id: row.id,
					handle: row.handle,
					displayName: row.displayName,
					number: row.number,
					createdAt: row.createdAt.toISOString(),
				})),
				total: totalRow?.value ?? 0,
				page,
				pageSize,
			}
		})
		const ids = read.items.map((item) => item.id)
		const [rolesOf, scopedOf] = await Promise.all([roles.rolesOf(ids), roles.scopedRolesOf(ids)])
		return {
			...read,
			items: read.items.map((item) => ({
				...item,
				roles: rolesOf.get(item.id) ?? [],
				scopedRoles: scopedOf.get(item.id) ?? [],
			})),
		}
	}

	/**
	 * Privileged: callers (identity setup, admin tooling) decide who may grant roles. Lasting
	 * unless `expiresAt` (optionally scoped to `categoryId`); granting again replaces the expiry.
	 */
	async grantRole(
		userId: string,
		role: RoleId,
		expiresAt: Date | null = null,
		categoryId: string | null = null,
	): Promise<ForumResult<void>> {
		if (!isEntityId(userId)) return notFound('user')
		if (userId === (await this.findGhostId())) return notFound('user')
		return this.roles.assign(userId, role, expiresAt, categoryId)
	}

	// ── Categories ──────────────────────────────────────────────────────────────────────────

	/** Every category the principal may see, in display order, with what they may do there. */
	async listCategories(principal: Principal): Promise<ViewerCategoryDto[]> {
		const rows = await this.read((db) =>
			db.select().from(categories).orderBy(asc(categories.position), asc(categories.name)),
		)
		return rows
			.filter((row) => this.can(principal, 'category.view', { categoryId: row.id }))
			.map((row) => ({
				...toCategoryDto(row),
				can: {
					createThread: this.can(principal, 'thread.create', { categoryId: row.id }),
					reply: this.can(principal, 'post.create', { categoryId: row.id }),
				},
			}))
	}

	/**
	 * Every category for the admin pages, in display order. Whoever manages categories or roles gets
	 * the ones hidden from them too: they have to be able to open them up again.
	 */
	async manageableCategories(principal: Principal): Promise<CategoryDto[]> {
		const all = this.can(principal, 'category.manage') || this.can(principal, 'roles.manage')
		const rows = await this.read((db) =>
			db.select().from(categories).orderBy(asc(categories.position), asc(categories.name)),
		)
		return rows
			.filter((row) => all || this.can(principal, 'category.view', { categoryId: row.id }))
			.map(toCategoryDto)
	}

	/** Swaps a board with its neighbour in the display order, then numbers the boards 10, 20, 30, … */
	async moveCategory(
		principal: Principal,
		categoryId: string,
		direction: 'up' | 'down',
	): Promise<ForumResult<void>> {
		if (!this.can(principal, 'category.manage')) return denied(principal)
		const moved = await this.ctx.db.transaction(async (tx): Promise<ForumResult<void>> => {
			const boards = await tx
				.select({ id: categories.id, position: categories.position })
				.from(categories)
				.where(eq(categories.kind, 'board'))
				.orderBy(asc(categories.position), asc(categories.name))
				.for('no key update')
			const index = boards.findIndex((board) => board.id === categoryId)
			const board = boards[index]
			if (!board) return notFound('category')
			const target = direction === 'up' ? index - 1 : index + 1
			const other = boards[target]
			if (other) {
				boards[index] = other
				boards[target] = board
			}
			for (const [i, { id, position }] of boards.entries()) {
				if (position === (i + 1) * 10) continue
				// oxlint-disable-next-line no-await-in-loop -- one query at a time on the transaction client.
				await tx
					.update(categories)
					.set({ position: (i + 1) * 10 })
					.where(eq(categories.id, id))
			}
			return Result.ok()
		})
		if (moved.isOk()) await this.listingsChanged()
		return moved
	}

	/**
	 * For operators: counts replies and the threads and posts of every category again, and corrects
	 * what is off. Returns how many rows were. Writes wait while it runs.
	 */
	async recountTotals(): Promise<Readonly<{ threads: number; categories: number }>> {
		const fixed = await this.ctx.db.transaction(async (tx) => {
			await tx.execute(sql`lock table ${threads}, ${categories} in share row exclusive mode`)
			const replies = sql<number>`(select count(*)::int from ${posts} where ${posts.threadId} = ${threads.id} and not ${posts.opening} and ${posts.deletedAt} is null)`
			const threadRows = await tx
				.update(threads)
				.set({ replyCount: replies })
				.where(ne(threads.replyCount, replies))
				.returning({ id: threads.id })
			const visible = sql`from ${threads} where ${threads.categoryId} = ${categories.id} and ${threads.deletedAt} is null`
			const threadTotal = sql<number>`(select count(*)::int ${visible})`
			const postTotal = sql<number>`(select coalesce(sum(${threads.replyCount} + 1), 0)::int ${visible})`
			const categoryRows = await tx
				.update(categories)
				.set({ threadCount: threadTotal, postCount: postTotal })
				.where(or(ne(categories.threadCount, threadTotal), ne(categories.postCount, postTotal)))
				.returning({ id: categories.id })
			return { threads: threadRows.length, categories: categoryRows.length }
		})
		if (fixed.threads + fixed.categories > 0) await this.listingsChanged()
		return fixed
	}

	async createCategory(
		principal: Principal,
		input: CreateCategoryInput,
	): Promise<ForumResult<CategoryDto>> {
		if (!this.can(principal, 'category.manage')) return denied(principal)
		const name = validateCategoryName(input.name)
		if (!name.ok) return invalid(name.error)
		const slug = validateSlug(input.slug ?? slugify(name.value))
		if (!slug.ok) {
			return invalid(input.slug === undefined ? errorDetail('slug.derive_failed') : slug.error)
		}
		const description = validateCategoryDescription(input.description ?? '')
		if (!description.ok) return invalid(description.error)
		let i18n: CategoryI18n = {}
		if (input.i18n !== undefined) {
			const checked = validateCategoryI18n(input.i18n)
			if (!checked.ok) return invalid(checked.error)
			i18n = checked.value
		}
		const position = input.position ?? 0
		if (!isPosition(position)) return invalid(errorDetail('position.not_integer'))

		const [row] = await this.ctx.db.transaction((tx) =>
			tx
				.insert(categories)
				.values({
					name: name.value,
					slug: slug.value,
					description: description.value,
					i18n,
					position,
					createdAt: new Date(),
				})
				.onConflictDoNothing({ target: categories.slug })
				.returning(),
		)
		if (row) await this.listingsChanged()
		return row ? Result.ok(toCategoryDto(row)) : fail('conflict', 'category.slug_taken')
	}

	async updateCategory(
		principal: Principal,
		categoryId: string,
		input: UpdateCategoryInput,
	): Promise<ForumResult<CategoryDto>> {
		if (!this.can(principal, 'category.manage', { categoryId })) return denied(principal)
		if (!isEntityId(categoryId)) return notFound('category')
		const patch: Partial<Pick<CategoryRow, 'name' | 'slug' | 'description' | 'i18n' | 'position'>> =
			{}
		if (input.name !== undefined) {
			const name = validateCategoryName(input.name)
			if (!name.ok) return invalid(name.error)
			patch.name = name.value
		}
		if (input.slug !== undefined) {
			const slug = validateSlug(input.slug)
			if (!slug.ok) return invalid(slug.error)
			patch.slug = slug.value
		}
		if (input.description !== undefined) {
			const description = validateCategoryDescription(input.description)
			if (!description.ok) return invalid(description.error)
			patch.description = description.value
		}
		if (input.i18n !== undefined) {
			const checked = validateCategoryI18n(input.i18n)
			if (!checked.ok) return invalid(checked.error)
			patch.i18n = checked.value
		}
		if (input.position !== undefined) {
			if (!isPosition(input.position)) return invalid(errorDetail('position.not_integer'))
			patch.position = input.position
		}

		const updated = await this.ctx.db.transaction(async (tx) => {
			const [current] = await tx.select().from(categories).where(eq(categories.id, categoryId))
			if (!current) return notFound('category')
			if (Object.keys(patch).length === 0) return Result.ok(toCategoryDto(current))
			if (patch.slug !== undefined && patch.slug !== current.slug) {
				// The anonymity settings name the category by its slug and would lose it.
				if (current.defaultAnonymous) return fail('conflict', 'category.slug_anonymous')
				const [taken] = await tx
					.select({ id: categories.id })
					.from(categories)
					.where(eq(categories.slug, patch.slug))
				if (taken) return fail('conflict', 'category.slug_taken')
			}
			const [row] = await tx
				.update(categories)
				.set(patch)
				.where(eq(categories.id, categoryId))
				.returning()
			return row ? Result.ok(toCategoryDto(row)) : notFound('category')
		})
		if (updated.isOk()) await this.listingsChanged()
		return updated
	}

	/** Only a category that never held a thread can be removed; history is not discarded. */
	async deleteCategory(principal: Principal, categoryId: string): Promise<ForumResult<void>> {
		if (!this.can(principal, 'category.manage', { categoryId })) return denied(principal)
		if (!isEntityId(categoryId)) return notFound('category')
		const outcome = await this.ctx.db.transaction(async (tx) => {
			const [current] = await tx
				.select({ kind: categories.kind })
				.from(categories)
				.where(eq(categories.id, categoryId))
			if (current?.kind === 'stream') return fail('conflict', 'category.stream_undeletable')
			const [used] = await tx
				.select({ id: threads.id })
				.from(threads)
				.where(eq(threads.categoryId, categoryId))
				.limit(1)
			if (used) return fail('conflict', 'category.not_empty')
			const removed = await tx
				.delete(categories)
				.where(eq(categories.id, categoryId))
				.returning({ id: categories.id })
			return removed.length > 0 ? Result.ok() : notFound('category')
		})
		if (outcome.isOk()) {
			// Its grants went with it.
			await this.roles.load()
			await this.listingsChanged()
		}
		return outcome
	}

	// ── Threads ─────────────────────────────────────────────────────────────────────────────

	/**
	 * One page of threads (topics and notes) across every category the viewer may see. `sort` is
	 * `active` (latest activity, the default), `new` (latest started) or `hot`: replies plus
	 * engagement, decaying with age (`(replies + engagement) / (hours + 2) ^ gravity`), among
	 * threads active in the last `HOT_WINDOW_DAYS` days.
	 *
	 * `scope: 'following'` keeps only threads by people the viewer follows (and their own) and
	 * threads in categories they follow, as the follow graph says; it is empty for guests and while
	 * no graph is installed. Those pages are per reader, so they are never cached.
	 */
	async listRecentThreads(
		principal: Principal,
		paging: PageRequest = {},
		filter: RecentThreadsFilter = {},
	): Promise<RecentThreadsDto> {
		const { page, pageSize } = normalizePage(paging)
		const sort = filter.sort ?? 'active'
		const empty: RecentThreadsDto = { items: [], page, pageSize, total: 0 }
		const visibleCategories = await this.visibleCategories(principal)
		if (visibleCategories.length === 0) return empty
		const visibleIds = visibleCategories.map((category) => category.id)
		const scoped = await this.scopeFilter(principal, visibleIds, filter.scope)
		if (scoped === null) return empty
		const following = scoped.where
		const categoriesById = new Map<string, CategorySummaryDto>(
			visibleCategories.map(({ id, slug, name, i18n }) => [
				id,
				{ id, slug, name, ...(i18n === undefined ? {} : { i18n }) },
			]),
		)
		const gravity = this.ctx.config.social.hotGravity
		const hotScore = sql`(${threads.replyCount} + ${threads.engagement})::float8 / power(extract(epoch from (now() - ${threads.createdAt})) / 3600 + 2, ${gravity}::float8)`
		const load = () =>
			this.read(async (db): Promise<RecentListing> => {
				const visible = and(
					inArray(threads.categoryId, visibleIds),
					isNull(threads.deletedAt),
					sort === 'hot'
						? gte(threads.lastPostAt, new Date(Date.now() - HOT_WINDOW_DAYS * 86_400_000))
						: undefined,
					following,
				)
				const order =
					sort === 'new'
						? [desc(threads.createdAt), desc(threads.id)]
						: sort === 'hot'
							? [desc(hotScore), desc(threads.lastPostAt), desc(threads.id)]
							: [desc(threads.lastPostAt), desc(threads.id)]
				const [total] = await db.select({ value: count() }).from(threads).where(visible)
				const rows = await db
					.select({ thread: threads, author, kind: categories.kind })
					.from(threads)
					.innerJoin(users, eq(users.id, threads.authorId))
					.innerJoin(categories, eq(categories.id, threads.categoryId))
					.where(visible)
					.orderBy(...order)
					.limit(pageSize)
					.offset((page - 1) * pageSize)
				const list = rows.map((row) => toThreadDto(row.thread, row.author, row.kind))
				return {
					threads: list,
					openings: await this.noteOpenings(db, list),
					latestReplies: await this.latestRepliesOf(
						db,
						list.filter((thread) => thread.kind === 'note' && thread.replyCount > 0),
					),
					total: total?.value ?? 0,
				}
			})
		const read =
			page <= CACHED_PAGES && following === undefined
				? await this.cachedListing(
						`recent:${sort}${sort === 'hot' ? gravity : ''}:${page}:${pageSize}:${digest(visibleIds.join(','))}`,
						load,
						isRecentListing,
					)
				: await load()

		const extendedThreads = await this.extended(
			'thread',
			principal,
			await this.withLatestReplies(
				principal,
				await this.withOpenings(principal, read.threads, read.openings),
				read.latestReplies,
			),
		)
		const items: RecentThreadDto[] = extendedThreads.flatMap((thread) => {
			const category = categoriesById.get(thread.categoryId)
			return category ? [{ ...thread, category }] : []
		})
		return {
			items,
			page,
			pageSize,
			total: read.total,
		}
	}

	/**
	 * For extension plugins: how busy each category is, for every category (the stream included):
	 * visible posts and distinct active authors of the last 24 hours, and the trimmed daily average
	 * over complete baseline days before that (up to 14 days, capped by category age; `null` when
	 * younger than one full baseline day). Plain counts with no viewer: callers decide who sees them.
	 */
	async categoryActivity(): Promise<CategoryActivity[]> {
		const now = Date.now()
		const dayAgoMs = now - DAY_MS
		const dayAgo = new Date(dayAgoMs)
		const since = new Date(dayAgoMs - ACTIVITY_BASELINE_DAYS * DAY_MS)
		const sinceSec = since.getTime() / 1000
		const [allCategories, recentRows, bucketRows] = await this.read((db) => {
			const bucketed = db
				.select({
					categoryId: threads.categoryId,
					bucket:
						sql<number>`floor((extract(epoch from ${posts.createdAt}) - ${sinceSec}::double precision) / 86400)::int`.as(
							'bucket',
						),
				})
				.from(posts)
				.innerJoin(threads, eq(threads.id, posts.threadId))
				.where(
					and(
						isNull(posts.deletedAt),
						isNull(threads.deletedAt),
						gte(posts.createdAt, since),
						lt(posts.createdAt, dayAgo),
					),
				)
				.as('bucketed')
			return Promise.all([
				db.select({ id: categories.id, createdAt: categories.createdAt }).from(categories),
				db
					.select({
						categoryId: threads.categoryId,
						last24h: sql<number>`count(*)::int`,
						activeAuthors24h: sql<number>`count(distinct ${posts.authorId})::int`,
					})
					.from(posts)
					.innerJoin(threads, eq(threads.id, posts.threadId))
					.where(
						and(isNull(posts.deletedAt), isNull(threads.deletedAt), gte(posts.createdAt, dayAgo)),
					)
					.groupBy(threads.categoryId),
				db
					.select({
						categoryId: bucketed.categoryId,
						bucket: bucketed.bucket,
						count: sql<number>`count(*)::int`,
					})
					.from(bucketed)
					.groupBy(bucketed.categoryId, bucketed.bucket),
			])
		})
		const recentByCategory = new Map(recentRows.map((row) => [row.categoryId, row]))
		const bucketsByCategory = new Map<string, number[]>()
		for (const row of bucketRows) {
			let buckets = bucketsByCategory.get(row.categoryId)
			if (!buckets) {
				buckets = Array.from<number>({ length: ACTIVITY_BASELINE_DAYS }).fill(0)
				bucketsByCategory.set(row.categoryId, buckets)
			}
			const index = Math.min(ACTIVITY_BASELINE_DAYS - 1, Math.max(0, row.bucket))
			buckets[index] = (buckets[index] ?? 0) + row.count
		}
		return allCategories.map((category) => {
			const recent = recentByCategory.get(category.id)
			const baselineDays = Math.min(
				ACTIVITY_BASELINE_DAYS,
				Math.max(0, Math.floor((dayAgoMs - category.createdAt.getTime()) / DAY_MS)),
			)
			const dailyCounts =
				baselineDays === 0
					? []
					: (
							bucketsByCategory.get(category.id) ??
							Array.from<number>({ length: ACTIVITY_BASELINE_DAYS }).fill(0)
						).slice(ACTIVITY_BASELINE_DAYS - baselineDays)
			return {
				categoryId: category.id,
				last24h: recent?.last24h ?? 0,
				activeAuthors24h: recent?.activeAuthors24h ?? 0,
				dailyAverage: trimmedDailyAverage(dailyCounts),
			}
		})
	}

	/**
	 * For extension plugins that keep lists of threads of their own (a topic, a collection): those
	 * threads as the overview lists them (category, note openings, latest reply, `ext`), in the
	 * order given. Threads the principal may not see, deleted ones and unknown IDs are left out, and
	 * repeated IDs count once; only the first `THREAD_SUMMARIES_MAX` IDs are read. Never cached: the
	 * list is the caller's.
	 */
	async getThreadSummaries(
		principal: Principal,
		threadIds: readonly string[],
	): Promise<RecentThreadDto[]> {
		const ids = [...new Set(threadIds.filter(isEntityId))].slice(0, THREAD_SUMMARIES_MAX)
		if (ids.length === 0) return []
		const visibleCategories = await this.visibleCategories(principal)
		if (visibleCategories.length === 0) return []
		const categoriesById = new Map<string, CategorySummaryDto>(
			visibleCategories.map(({ id, slug, name, i18n }) => [
				id,
				{ id, slug, name, ...(i18n === undefined ? {} : { i18n }) },
			]),
		)
		const read = await this.read(async (db) => {
			const rows = await db
				.select({ thread: threads, author, kind: categories.kind })
				.from(threads)
				.innerJoin(users, eq(users.id, threads.authorId))
				.innerJoin(categories, eq(categories.id, threads.categoryId))
				.where(
					and(
						inArray(threads.id, ids),
						inArray(threads.categoryId, [...categoriesById.keys()]),
						isNull(threads.deletedAt),
					),
				)
			const position = new Map(ids.map((id, index) => [id, index]))
			const list = rows
				.map((row) => toThreadDto(row.thread, row.author, row.kind))
				.toSorted((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0))
			return {
				threads: list,
				openings: await this.noteOpenings(db, list),
				latestReplies: await this.latestRepliesOf(
					db,
					list.filter((thread) => thread.kind === 'note' && thread.replyCount > 0),
				),
			}
		})
		const extendedThreads = await this.extended(
			'thread',
			principal,
			await this.withLatestReplies(
				principal,
				await this.withOpenings(principal, read.threads, read.openings),
				read.latestReplies,
			),
		)
		return extendedThreads.flatMap((thread) => {
			const category = categoriesById.get(thread.categoryId)
			return category ? [{ ...thread, category }] : []
		})
	}

	/**
	 * The `following` scope as a condition on threads (`where` is undefined for `all`), or null
	 * when it matches nothing: a guest, no follow graph, or one that failed.
	 */
	private async scopeFilter(
		principal: Principal,
		visibleIds: readonly string[],
		scope: RecentScope | undefined,
	): Promise<Readonly<{ where: SQL | undefined }> | null> {
		if (scope !== 'following') return { where: undefined }
		if (principal.userId === null) return null
		const followed = await this.followedBy(principal.userId)
		if (followed === null) return null
		const visibleSet = new Set(visibleIds)
		const userIds = [...new Set([principal.userId, ...followed.userIds])].filter(isEntityId)
		const categoryIds = followed.categoryIds.filter((id) => visibleSet.has(id))
		return {
			where: or(
				and(eq(threads.anonymous, false), inArray(threads.authorId, userIds)),
				categoryIds.length > 0 ? inArray(threads.categoryId, categoryIds) : undefined,
			),
		}
	}

	/**
	 * How many threads of a list have something new since `since` that the viewer did not write
	 * themselves: the overview feed (`sort` and `scope` as in `listRecentThreads`), or one category
	 * when `categorySlug` is given. `active` counts threads with a new visible post by someone
	 * else, `new` only threads someone else started. Only categories the viewer may see count, and
	 * the count stops at `ACTIVITY_COUNT_MAX`. Clients poll it, so it is one indexed count query
	 * after the category list, never cached: the answer depends on the viewer and the instant.
	 */
	async activitySince(
		principal: Principal,
		query: ActivityQuery,
	): Promise<ForumResult<ActivityCount>> {
		const since = parseInstant(query.since)
		if (since === null) return fail('invalid', 'request.invalid')
		// DTO instants are formatted in milliseconds (`toISOString()`), while PostgreSQL `now()`
		// carries microseconds; advance past the rest of `since`'s millisecond.
		const after = new Date(since.getTime() + 1)
		const visible = await this.visibleCategories(principal)
		let categoryIds = visible.map((category) => category.id)
		if (query.categorySlug !== undefined) {
			const category = visible.find((entry) => entry.slug === query.categorySlug)
			if (!category) return notFound('category')
			categoryIds = [category.id]
		}
		if (categoryIds.length === 0) return Result.ok({ count: 0 })
		const scoped = await this.scopeFilter(principal, categoryIds, query.scope)
		if (scoped === null) return Result.ok({ count: 0 })
		const viewerId = principal.userId
		const value = await this.read(async (db) => {
			const listed = and(
				inArray(threads.categoryId, categoryIds),
				isNull(threads.deletedAt),
				scoped.where,
			)
			const where =
				query.sort === 'new'
					? and(
							listed,
							gte(threads.createdAt, after),
							viewerId === null ? undefined : ne(threads.authorId, viewerId),
						)
					: and(
							listed,
							// Every post bumps `last_post_at`, so this narrows to the threads worth checking.
							gte(threads.lastPostAt, after),
							hasRows(
								db
									.select({ id: posts.id })
									.from(posts)
									.where(
										and(
											eq(posts.threadId, threads.id),
											gte(posts.createdAt, after),
											isNull(posts.deletedAt),
											viewerId === null ? undefined : ne(posts.authorId, viewerId),
										),
									),
							),
						)
			const matching = db
				.select({ id: threads.id })
				.from(threads)
				.where(where)
				.limit(ACTIVITY_COUNT_MAX)
				.as('matching')
			const [row] = await db.select({ value: count() }).from(matching)
			return row?.value ?? 0
		})
		return Result.ok({ count: value })
	}

	/**
	 * How many visible posts (floors and replies inside them) others added to a thread since
	 * `since`, and the lowest floor number among them, for a 「新回复」 prompt to jump to.
	 */
	async threadActivitySince(
		principal: Principal,
		threadRef: string,
		sinceValue: string,
	): Promise<ForumResult<ThreadActivity>> {
		if (!parseThreadRef(threadRef)) return notFound('thread')
		const since = parseInstant(sinceValue)
		if (since === null) return fail('invalid', 'request.invalid')
		const after = new Date(since.getTime() + 1)
		const viewerId = principal.userId
		return this.read(async (db): Promise<ForumResult<ThreadActivity>> => {
			const found = await this.findThread(db, threadRef)
			if (!found || !this.can(principal, 'thread.view', this.threadResource(found.thread))) {
				return notFound('thread')
			}
			const [row] = await db
				.select({
					value: count(),
					floor: sql<number | null>`min(${posts.number})`.mapWith((raw) =>
						raw === null ? null : Number(raw),
					),
				})
				.from(posts)
				.where(
					and(
						eq(posts.threadId, found.thread.id),
						gte(posts.createdAt, after),
						isNull(posts.deletedAt),
						viewerId === null ? undefined : ne(posts.authorId, viewerId),
					),
				)
			const value = row?.value ?? 0
			const floor = row?.floor ?? null
			return Result.ok({ count: value, floor: value === 0 ? null : floor })
		})
	}

	/**
	 * `activitySince` as a long poll: answers at once when more than `wait.known` threads have
	 * news, else waits for a write on the list's channel (one category's, or every list's) and
	 * counts again, until `wait.waitMs` (at most `ACTIVITY_WAIT_MAX_MS`) have passed.
	 */
	async awaitActivity(
		principal: Principal,
		query: ActivityQuery,
		wait: ActivityWait,
	): Promise<ForumResult<ActivityCount>> {
		let channels: BusChannel[] = ['list']
		if (query.categorySlug !== undefined) {
			const category = (await this.visibleCategories(principal)).find(
				(entry) => entry.slug === query.categorySlug,
			)
			if (category) channels = [`category:${category.id}`]
		}
		// Readers of the same page wake together and ask the same question.
		const key = JSON.stringify([principal.userId, query])
		return this.hold(channels, wait, () =>
			this.sharedCount(key, () => this.activitySince(principal, query)),
		)
	}

	/** `threadActivitySince` as a long poll on the thread's channel; see `awaitActivity`. */
	async awaitThreadActivity(
		principal: Principal,
		threadRef: string,
		since: string,
		wait: ActivityWait,
	): Promise<ForumResult<ThreadActivity>> {
		const found = parseThreadRef(threadRef)
			? await this.read((db) => this.findThread(db, threadRef))
			: undefined
		const countNow = () => this.threadActivitySince(principal, threadRef, since)
		// An unknown or hidden thread answers its 404 at once.
		if (!found) return countNow()
		const key = JSON.stringify([principal.userId, threadRef, since])
		return this.hold([`thread:${found.thread.id}`], wait, () => this.sharedCount(key, countNow))
	}

	/** `longPoll` within what one source may hold; past it the count is answered without waiting. */
	private async hold<T extends Readonly<{ count: number }>>(
		channels: readonly BusChannel[],
		wait: ActivityWait,
		countNow: () => Promise<ForumResult<T>>,
	): Promise<ForumResult<T>> {
		const { source } = wait
		if (source === undefined) return this.longPoll(channels, wait, countNow)
		const held = this.heldBySource.get(source) ?? 0
		if (held >= ACTIVITY_WAITERS_PER_SOURCE) return countNow()
		this.heldBySource.set(source, held + 1)
		try {
			return await this.longPoll(channels, wait, countNow)
		} finally {
			const left = (this.heldBySource.get(source) ?? 1) - 1
			if (left > 0) this.heldBySource.set(source, left)
			else this.heldBySource.delete(source)
		}
	}

	/** The answer of a count someone else started a moment ago, when nothing was written since. */
	private async sharedCount<T>(
		key: string,
		countNow: () => Promise<ForumResult<T>>,
	): Promise<ForumResult<T>> {
		if (this.counts.writes !== this.writes) this.counts = { writes: this.writes, byKey: new Map() }
		const { byKey } = this.counts
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a key belongs to one kind of count.
		const running = byKey.get(key) as Promise<ForumResult<T>> | undefined
		if (running) return running
		const started = countNow()
		byKey.set(key, started)
		try {
			return await started
		} finally {
			setTimeout(() => byKey.delete(key), SHARED_COUNT_MS).unref()
		}
	}

	/**
	 * Counts, and while the count is not above `known` waits for a message on `channels` and counts
	 * again. The wait starts before each count, so a write landing in between still wakes it.
	 */
	private async longPoll<T extends Readonly<{ count: number }>>(
		channels: readonly BusChannel[],
		wait: ActivityWait,
		countNow: () => Promise<ForumResult<T>>,
		deadline = Date.now() + Math.min(Math.max(wait.waitMs, 0), ACTIVITY_WAIT_MAX_MS),
	): Promise<ForumResult<T>> {
		const stop = new AbortController()
		const onAbort = () => stop.abort()
		wait.signal?.addEventListener('abort', onAbort, { once: true })
		const pending = this.bus.wait(channels, Math.max(0, deadline - Date.now()), stop.signal)
		let result: ForumResult<T>
		let outcome: Awaited<typeof pending>
		try {
			result = await countNow()
			const settled =
				result.isErr() ||
				result.value.count > wait.known ||
				Date.now() >= deadline ||
				wait.signal?.aborted === true
			if (settled) return result
			outcome = await pending
		} finally {
			stop.abort()
			wait.signal?.removeEventListener('abort', onAbort)
		}
		if (outcome !== 'message') return result
		// Many pages wake on one write: spread their counts over a moment.
		await new Promise((resolve) =>
			setTimeout(resolve, Math.min(50 + Math.random() * 400, deadline - Date.now())),
		)
		return this.longPoll(channels, wait, countNow, deadline)
	}

	/** Every category the viewer may see, in display order. */
	private async visibleCategories(principal: Principal) {
		const all = await this.read((db) =>
			db
				.select({
					id: categories.id,
					slug: categories.slug,
					name: categories.name,
					i18n: categories.i18n,
				})
				.from(categories)
				.orderBy(asc(categories.position), asc(categories.id)),
		)
		return all
			.filter((category) => this.can(principal, 'category.view', { categoryId: category.id }))
			.map(({ id, slug, name, i18n }) => {
				const cleaned = pruneLocalizedMap(i18n)
				return { id, slug, name, ...(cleaned === undefined ? {} : { i18n: cleaned }) }
			})
	}

	/**
	 * The overview's community panel: how many members there are, who joined last, and who posted
	 * most in the last `ACTIVE_WINDOW_DAYS` days. Only posts in categories the viewer may see count,
	 * and none in anonymous threads.
	 */
	async communityPulse(principal: Principal): Promise<CommunityDto> {
		const visibleIds = (await this.visibleCategories(principal)).map((category) => category.id)
		const read = await this.cachedListing(
			`community:${digest(visibleIds.join(','))}`,
			() =>
				this.read(async (db): Promise<CommunityListing> => {
					const member = ne(users.subject, GHOST_SUBJECT)
					const [members] = await db.select({ value: count() }).from(users).where(member)
					const newest = await db
						.select({ id: users.id, handle: users.handle, displayName: users.displayName })
						.from(users)
						.where(member)
						.orderBy(desc(users.number))
						.limit(COMMUNITY_LIST_SIZE)
					const since = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86_400_000)
					const posted = count()
					const active =
						visibleIds.length === 0
							? []
							: await db
									.select({
										id: users.id,
										handle: users.handle,
										displayName: users.displayName,
										posts: posted,
									})
									.from(posts)
									.innerJoin(threads, eq(threads.id, posts.threadId))
									.innerJoin(users, eq(users.id, posts.authorId))
									.where(
										and(
											inArray(threads.categoryId, visibleIds),
											eq(threads.anonymous, false),
											isNull(threads.deletedAt),
											isNull(posts.deletedAt),
											gte(posts.createdAt, since),
											member,
										),
									)
									.groupBy(users.id, users.handle, users.displayName, users.number)
									.orderBy(desc(posted), asc(users.number))
									.limit(COMMUNITY_LIST_SIZE)
					return { members: members?.value ?? 0, newest, active }
				}),
			isCommunityListing,
		)
		const byId = await this.extendedUsers(principal, [
			...read.newest,
			...read.active.map(({ id, handle, displayName }) => ({ id, handle, displayName })),
		])
		const userOf = (user: UserDto): UserDto => byId.get(user.id) ?? user
		return {
			members: read.members,
			newMembers: read.newest.map(userOf),
			activeMembers: read.active.map(({ posts: total, ...user }) => ({
				user: userOf(user),
				posts: total,
			})),
			days: ACTIVE_WINDOW_DAYS,
		}
	}

	/** One page of a category's threads: pinned first, then most recently active. */
	async listThreads(
		principal: Principal,
		categorySlug: string,
		paging: PageRequest = {},
	): Promise<ForumResult<CategoryThreadsDto>> {
		const { page, pageSize } = normalizePage(paging)
		const load = () =>
			this.read(async (db): Promise<CategoryListing | null> => {
				const [category] = await db
					.select()
					.from(categories)
					.where(eq(categories.slug, categorySlug))
				if (!category) return null
				const visible = and(eq(threads.categoryId, category.id), isNull(threads.deletedAt))
				const [total] = await db.select({ value: count() }).from(threads).where(visible)
				const rows = await db
					.select({ thread: threads, author })
					.from(threads)
					.innerJoin(users, eq(users.id, threads.authorId))
					.where(visible)
					.orderBy(desc(threads.pinned), desc(threads.lastPostAt), desc(threads.id))
					.limit(pageSize)
					.offset((page - 1) * pageSize)
				const list = rows.map((row) => toThreadDto(row.thread, row.author, category.kind))
				return {
					category: toCategoryDto(category),
					threads: list,
					openings: await this.noteOpenings(db, list),
					total: total?.value ?? 0,
				}
			})
		const listing =
			page <= CACHED_PAGES
				? await this.cachedListing(
						`category:${digest(categorySlug)}:${page}:${pageSize}`,
						load,
						isCategoryListing,
					)
				: await load()
		if (!listing || !this.can(principal, 'category.view', { categoryId: listing.category.id })) {
			return notFound('category')
		}
		const { category } = listing
		return Result.ok({
			category,
			threads: {
				items: await this.extended(
					'thread',
					principal,
					await this.withOpenings(principal, listing.threads, listing.openings),
				),
				page,
				pageSize,
				total: listing.total,
			},
			can: {
				createThread: this.can(principal, 'thread.create', { categoryId: category.id }),
			},
		})
	}

	/**
	 * A thread with one page of its top-level posts, oldest first; deleted ones stay as
	 * placeholders. Each carries its first `REPLY_PREVIEW` replies (all of them, up to
	 * `REPLY_EXPAND_MAX`, for `expandFloor`) and how many there are.
	 */
	async getThread(
		principal: Principal,
		threadRef: string,
		paging: ThreadPageRequest = {},
	): Promise<ForumResult<ThreadDetailDto>> {
		if (!parseThreadRef(threadRef)) return notFound('thread')
		const { page, pageSize } = normalizePage(paging)
		const detail = await this.read(async (db): Promise<ForumResult<ThreadDetailDto>> => {
			const found = await this.findThread(db, threadRef)
			if (!found || !this.can(principal, 'thread.view', this.threadResource(found.thread))) {
				return notFound('thread')
			}
			const { thread, category } = found
			const topLevel = and(eq(posts.threadId, thread.id), isNull(posts.parentId))
			const [total] = await db.select({ value: count() }).from(posts).where(topLevel)
			const rows = await db
				.select({ post: posts, author })
				.from(posts)
				.innerJoin(users, eq(users.id, posts.authorId))
				.where(topLevel)
				.orderBy(asc(posts.number), asc(posts.id))
				.limit(pageSize)
				.offset((page - 1) * pageSize)
			const expandId = rows.find((row) => row.post.number === paging.expandFloor)?.post.id
			const replies = await this.replyPreviews(
				db,
				principal,
				thread,
				rows.map((row) => row.post.id),
				expandId,
			)
			const resource = this.threadResource(thread)
			return Result.ok({
				thread: toThreadDto(thread, found.author, category.kind),
				category: toCategoryDto(category),
				posts: {
					items: rows.map((row) => ({
						...this.toPostDto(principal, row.post, row.author, thread),
						replies: replies.get(row.post.id) ?? { items: [], total: 0 },
					})),
					page,
					pageSize,
					total: total?.value ?? 0,
				},
				can: {
					reply: this.can(principal, 'post.create', resource),
					edit: this.can(principal, 'thread.edit', resource),
					delete: this.can(principal, 'thread.delete', resource),
					moderate: this.can(principal, 'thread.moderate', resource),
					move:
						this.can(principal, 'thread.moderate', resource) ||
						this.can(principal, 'thread.edit', resource),
				},
			})
		})
		if (detail.isErr()) return detail
		// Extensions answer after the core's own read has finished, each with one batch per entity:
		// the replies inside floors go in the same batch as the floors.
		const top = detail.value.posts.items
		const nested = top.flatMap((post) => post.replies?.items ?? [])
		const [[thread], extendedPosts] = await Promise.all([
			this.extended('thread', principal, [detail.value.thread]),
			this.extended('post', principal, [...top, ...nested]),
		])
		const byId = new Map(extendedPosts.map((post) => [post.id, post]))
		const items = top.map((post) => {
			const extended = byId.get(post.id) ?? post
			return post.replies
				? {
						...extended,
						replies: {
							total: post.replies.total,
							items: post.replies.items.map((reply) => byId.get(reply.id) ?? reply),
						},
					}
				: extended
		})
		return Result.ok({
			...detail.value,
			thread: thread ?? detail.value.thread,
			posts: { ...detail.value.posts, items },
		})
	}

	/**
	 * The first replies inside each of the given top-level posts and how many each has (deleted
	 * replies are left out). `expandId` names one whose replies are all wanted.
	 */
	private async replyPreviews(
		db: Db,
		principal: Principal,
		thread: ThreadRow,
		parentIds: readonly string[],
		expandId: string | undefined,
	): Promise<Map<string, { items: PostDto[]; total: number }>> {
		const previews = new Map<string, { items: PostDto[]; total: number }>()
		if (parentIds.length === 0) return previews
		const inFloors = and(
			eq(posts.threadId, thread.id),
			inArray(posts.parentId, [...parentIds]),
			isNull(posts.deletedAt),
		)
		const totals = await db
			.select({ parentId: posts.parentId, value: count() })
			.from(posts)
			.where(inFloors)
			.groupBy(posts.parentId)
		if (totals.length === 0) return previews
		const ranked = db
			.select({
				id: posts.id,
				parentId: posts.parentId,
				rank: sql<number>`row_number() over (partition by ${posts.parentId} order by ${posts.number})`.as(
					'rank',
				),
			})
			.from(posts)
			.where(inFloors)
			.as('ranked')
		const rows = await db
			.select({ post: posts, author, replyTo })
			.from(posts)
			.innerJoin(ranked, eq(ranked.id, posts.id))
			.innerJoin(users, eq(users.id, posts.authorId))
			.leftJoin(replyToUsers, eq(replyToUsers.id, posts.replyToId))
			.where(
				or(
					lte(ranked.rank, REPLY_PREVIEW),
					expandId === undefined
						? undefined
						: and(eq(ranked.parentId, expandId), lte(ranked.rank, REPLY_EXPAND_MAX)),
				),
			)
			.orderBy(asc(posts.number))
		for (const { parentId, value } of totals) {
			if (parentId !== null) previews.set(parentId, { items: [], total: value })
		}
		for (const row of rows) {
			const preview = row.post.parentId === null ? undefined : previews.get(row.post.parentId)
			preview?.items.push(
				this.toPostDto(principal, row.post, row.author, thread, userOrNull(row.replyTo)),
			)
		}
		return previews
	}

	/**
	 * One page of the replies inside a top-level post ("楼中楼"), oldest first, without deleted
	 * ones. `postId` is the top-level post.
	 */
	async listReplies(
		principal: Principal,
		postId: string,
		paging: PageRequest = {},
	): Promise<ForumResult<PageDto<PostDto>>> {
		if (!isEntityId(postId)) return notFound('floor')
		const { page, pageSize } = normalizePage(paging)
		const read = await this.read(async (db) => {
			const [row] = await db
				.select({ post: posts, thread: threads })
				.from(posts)
				.innerJoin(threads, eq(threads.id, posts.threadId))
				.where(and(eq(posts.id, postId), isNull(threads.deletedAt)))
			if (!row || !this.can(principal, 'thread.view', this.threadResource(row.thread))) {
				return null
			}
			const inFloor = and(eq(posts.parentId, row.post.id), isNull(posts.deletedAt))
			const [total] = await db.select({ value: count() }).from(posts).where(inFloor)
			const rows = await db
				.select({ post: posts, author, replyTo })
				.from(posts)
				.innerJoin(users, eq(users.id, posts.authorId))
				.leftJoin(replyToUsers, eq(replyToUsers.id, posts.replyToId))
				.where(inFloor)
				.orderBy(asc(posts.number))
				.limit(pageSize)
				.offset((page - 1) * pageSize)
			return {
				items: rows.map((reply) =>
					this.toPostDto(
						principal,
						reply.post,
						reply.author,
						row.thread,
						userOrNull(reply.replyTo),
					),
				),
				total: total?.value ?? 0,
			}
		})
		if (!read) return notFound('floor')
		return Result.ok({
			items: await this.extended('post', principal, read.items),
			page,
			pageSize,
			total: read.total,
		})
	}

	/**
	 * The versions of a visible post, oldest first: the original body, the body after each edit and
	 * the current one; a long history leaves its oldest ones out. Whoever may see the post may see
	 * its history, except for the bodies of versions withdrawn with `hidePostVersion`. An anonymous
	 * thread's editors are masked like its authors.
	 */
	async getPostHistory(principal: Principal, postId: string): Promise<ForumResult<PostHistoryDto>> {
		if (!isEntityId(postId)) return notFound('post')
		const read = await this.read(async (db) => {
			const found = await this.findPost(db, principal, postId)
			if (!found) return null
			// Each row holds the body as it was before an edit, made by `editor` at `createdAt`.
			const ofPost = eq(postRevisions.postId, found.post.id)
			const [total] = await db.select({ value: count() }).from(postRevisions).where(ofPost)
			const newest = await db
				.select({
					id: postRevisions.id,
					body: postRevisions.body,
					hiddenBy: postRevisions.hiddenBy,
					createdAt: postRevisions.createdAt,
					editor: author,
				})
				.from(postRevisions)
				.innerJoin(users, eq(users.id, postRevisions.editorId))
				.where(ofPost)
				.orderBy(desc(postRevisions.createdAt), desc(postRevisions.id))
				// One more than shown: that edit made the first version shown.
				.limit(POST_HISTORY_MAX + 1)
			return { found, edits: newest.toReversed(), total: total?.value ?? 0 }
		})
		if (!read) return notFound('post')
		const { found, edits, total } = read
		const before = edits.length > POST_HISTORY_MAX ? edits.shift() : undefined
		const omitted = Math.max(0, total - edits.length)
		const resource = this.postResource(found.post, found.thread)
		const moderator = this.can(principal, 'thread.moderate', resource)
		const mayHide = this.can(principal, 'post.edit', resource)
		const versions: PostHistoryDto['versions'] = []
		let editor: UserDto = before?.editor ?? found.author
		let at = before?.createdAt ?? found.post.createdAt
		for (const edit of edits) {
			const hidden = edit.hiddenBy !== null
			versions.push({
				number: omitted + versions.length + 1,
				revisionId: edit.id,
				body: hidden && !moderator ? '' : edit.body,
				hidden,
				canHide: moderator || (mayHide && edit.hiddenBy !== 'moderator'),
				editor,
				createdAt: at.toISOString(),
			})
			editor = edit.editor
			at = edit.createdAt
		}
		versions.push({
			number: omitted + versions.length + 1,
			revisionId: null,
			body: found.post.body,
			hidden: false,
			canHide: false,
			editor,
			createdAt: at.toISOString(),
		})
		if (!found.thread.anonymous) return Result.ok({ postId, omitted, versions })
		const post = this.toPostDto(principal, found.post, found.author, found.thread)
		const editors = [...new Map(versions.map((version) => [version.editor.id, version.editor]))]
		const masked = await this.extended(
			'post',
			principal,
			editors.map(([, user]) => ({ ...post, author: user })),
		)
		const maskOf = new Map(editors.map(([id], index) => [id, masked[index]?.author]))
		return Result.ok({
			postId,
			omitted,
			versions: versions.map((version) => ({
				...version,
				editor: maskOf.get(version.editor.id) ?? ANONYMOUS_USER,
			})),
		})
	}

	/**
	 * Withdraws an earlier version of a post from its public history, or shows it again: whoever may
	 * edit the post, or moderate its thread. What a moderator hid only a moderator shows again.
	 */
	async hidePostVersion(
		principal: Principal,
		postId: string,
		revisionId: string,
		hidden: boolean,
	): Promise<ForumResult<void>> {
		if (!isEntityId(postId) || !isEntityId(revisionId)) return notFound('post')
		return this.ctx.db.transaction(async (tx) => {
			const found = await this.claimPost(tx, principal, postId)
			if (!found) return notFound('post')
			const resource = this.postResource(found.post, found.thread)
			const moderator = this.can(principal, 'thread.moderate', resource)
			if (!moderator && !this.can(principal, 'post.edit', resource)) return denied(principal)
			const revision = and(eq(postRevisions.id, revisionId), eq(postRevisions.postId, postId))
			const [current] = await tx
				.select({ hiddenBy: postRevisions.hiddenBy })
				.from(postRevisions)
				.where(revision)
			if (!current) return notFound('post')
			if (current.hiddenBy === 'moderator' && !moderator) return denied(principal)
			await tx
				.update(postRevisions)
				.set({ hiddenBy: hidden ? (moderator ? 'moderator' : 'author') : null })
				.where(revision)
			return Result.ok()
		})
	}

	/**
	 * Where floor `floor` of a thread is shown: the page of top-level posts that holds it, or holds
	 * the floor it replies inside. What a link to `/t/<ref>/<floor>` resolves to.
	 */
	async locateFloor(
		principal: Principal,
		threadRef: string,
		floor: number,
		paging: PageRequest = {},
	): Promise<ForumResult<FloorLocationDto>> {
		if (!parseThreadRef(threadRef)) return notFound('thread')
		if (!isFloor(floor)) return notFound('floor')
		const { pageSize } = normalizePage(paging)
		const located = await this.read(async (db) => {
			const found = await this.findThread(db, threadRef)
			if (!found || !this.can(principal, 'thread.view', this.threadResource(found.thread))) {
				return notFound('thread')
			}
			const { thread } = found
			const [post] = await db
				.select({ parentId: posts.parentId, number: posts.number })
				.from(posts)
				.where(and(eq(posts.threadId, thread.id), eq(posts.number, floor)))
			if (!post) return notFound('floor')
			let topNumber = post.number
			let parentFloor: number | null = null
			if (post.parentId !== null) {
				const [parent] = await db
					.select({ number: posts.number })
					.from(posts)
					.where(eq(posts.id, post.parentId))
				if (!parent) return notFound('floor')
				topNumber = parent.number
				parentFloor = parent.number
			}
			const [before] = await db
				.select({ value: count() })
				.from(posts)
				.where(
					and(eq(posts.threadId, thread.id), isNull(posts.parentId), lte(posts.number, topNumber)),
				)
			return Result.ok({
				threadRef: formatThreadRef(thread.number, thread.slug),
				floor,
				page: Math.max(1, Math.ceil((before?.value ?? 1) / pageSize)),
				parentFloor,
			})
		})
		return located
	}

	/**
	 * Creates a thread together with its opening post. In a `stream` category it is a note: no
	 * title, and a body of at most `noteBodyMax()`.
	 */
	async createThread(
		principal: Principal,
		input: CreateThreadInput,
		publicationId?: string,
	): Promise<ForumResult<ThreadDto>> {
		const { categoryId } = input
		const authorId = principal.userId
		if (authorId === null) return denied(principal)
		if (!isEntityId(categoryId)) return notFound('category')
		const [target] = await this.read((db) =>
			db.select({ kind: categories.kind }).from(categories).where(eq(categories.id, categoryId)),
		)
		if (!target || !this.can(principal, 'category.view', { categoryId }))
			return notFound('category')
		const threadKind = kindOf(target.kind)
		let titleValue = ''
		if (threadKind === 'note') {
			if (typeof input.title !== 'string' || input.title.trim() !== '') {
				return invalid(errorDetail('thread.note_no_title'))
			}
		} else {
			const title = validateThreadTitle(input.title)
			if (!title.ok) return invalid(title.error)
			titleValue = title.value
		}
		const body = validatePostBody(
			input.body,
			threadKind === 'note' ? this.noteBodyMax() : undefined,
		)
		if (!body.ok) return invalid(body.error)
		if (!this.can(principal, 'thread.create', { categoryId })) return denied(principal)
		const slug = slugifyAsciiTitle(titleValue)
		const refused = await this.admit({ kind: 'thread.create', principal })
		if (refused) return Result.err(refused)

		const written = await this.ctx.db.transaction(
			async (
				tx,
			): Promise<ForumResult<Readonly<{ dto: ThreadDto; event: PostAfterWriteEvent }>>> => {
				const [by] = await tx.select(author).from(users).where(eq(users.id, authorId))
				if (!by) return denied(GUEST)
				const [category] = await tx
					.select({
						kind: categories.kind,
						slug: categories.slug,
						defaultAnonymous: categories.defaultAnonymous,
					})
					.from(categories)
					.where(eq(categories.id, categoryId))
				if (!category) return notFound('category')
				if (kindOf(category.kind) !== threadKind) return fail('conflict', 'category.kind_changed')
				const rejected = this.beforeWrite({
					kind: 'thread.create',
					principal,
					categoryId,
					threadKind,
					title: titleValue,
					body: body.value,
				})
				if (rejected) return Result.err(rejected)
				if (input.anonymous && !this.anonymityPolicy?.allowsOptIn())
					return fail('forbidden', 'anonymous.disabled')
				// Members expect to be anonymous here; better no thread than one under their name.
				if (category.defaultAnonymous && !this.anonymityPolicy)
					return fail('unavailable', 'anonymous.unavailable')
				const anonymous = input.anonymous === true || this.isDefaultAnonymous(category)
				const [thread] = await tx
					.insert(threads)
					.values({
						id: publicationId,
						categoryId,
						authorId,
						title: titleValue,
						slug,
						postSeq: 1,
						anonymous,
					})
					.returning()
				if (!thread) throw new Error('Thread insert returned no row')
				const [opening] = await tx
					.insert(posts)
					.values({
						threadId: thread.id,
						number: 1,
						authorId,
						body: body.value,
						opening: true,
					})
					.returning({ id: posts.id })
				if (!opening) throw new Error('Opening post insert returned no row')
				await tx
					.update(categories)
					.set({
						threadCount: sql`${categories.threadCount} + 1`,
						postCount: sql`${categories.postCount} + 1`,
					})
					.where(eq(categories.id, categoryId))
				const dto = toThreadDto(thread, by, category.kind)
				return Result.ok({
					dto,
					event: {
						kind: 'thread.created',
						principal,
						anonymous: thread.anonymous,
						scheduled: publicationId !== undefined,
						categoryId,
						threadId: thread.id,
						threadRef: dto.ref,
						threadKind,
						postId: opening.id,
						authorId,
						title: thread.title,
						body: body.value,
						createdAt: thread.createdAt.toISOString(),
					},
				})
			},
		)
		if (written.isErr()) return Result.err(written.error)
		await this.afterWrite(written.value.event)
		return this.extendedResult('thread', principal, written.value.dto)
	}

	/**
	 * Renames a thread (`thread.edit`), pins or locks it (`thread.moderate`) and/or moves it to
	 * another board (`thread.create` there, together with `thread.moderate` or `thread.edit` here).
	 * Only a moderator moves one to where more people can read it.
	 * A note has no title; moving it to a board turns it into a topic and takes one.
	 */
	async updateThread(
		principal: Principal,
		threadRef: string,
		input: UpdateThreadInput,
	): Promise<ForumResult<ThreadDto>> {
		if (!parseThreadRef(threadRef)) return notFound('thread')
		if (input.categoryId !== undefined && !isEntityId(input.categoryId)) return notFound('category')
		const patch: Partial<Pick<ThreadRow, 'title' | 'slug' | 'pinned' | 'locked' | 'categoryId'>> =
			{}
		if (input.title !== undefined) {
			const title = validateThreadTitle(input.title)
			if (!title.ok) return invalid(title.error)
			patch.title = title.value
			patch.slug = slugifyAsciiTitle(title.value)
		}
		if (input.pinned !== undefined) patch.pinned = input.pinned
		if (input.locked !== undefined) patch.locked = input.locked
		// Pinning and locking are moderation, not writing: only a new title is admitted.
		if (patch.title !== undefined && principal.userId !== null) {
			const refused = await this.admit({ kind: 'thread.update', principal })
			if (refused) return Result.err(refused)
		}

		const written = await this.ctx.db.transaction(
			async (
				tx,
			): Promise<ForumResult<Readonly<{ dto: ThreadDto; event: PostAfterWriteEvent | null }>>> => {
				const found = await this.claimThread(tx, threadRef)
				if (!found || !this.can(principal, 'thread.view', this.threadResource(found.thread))) {
					return notFound('thread')
				}
				const resource = this.threadResource(found.thread)
				const source = found.category
				const moderator = this.can(principal, 'thread.moderate', resource)
				let target: CategoryRow = source
				if (input.categoryId !== undefined && input.categoryId !== source.id) {
					const [row] = await tx
						.select()
						.from(categories)
						.where(eq(categories.id, input.categoryId))
					if (!row || !this.can(principal, 'category.view', { categoryId: row.id })) {
						return notFound('category')
					}
					if (row.kind === 'stream') return invalid(errorDetail('thread.topic_not_to_stream'))
					const mayMove = moderator || this.can(principal, 'thread.edit', resource)
					if (!mayMove || !this.can(principal, 'thread.create', { categoryId: row.id })) {
						return denied(principal)
					}
					// The replies move along, and their authors wrote them for fewer readers.
					if (!moderator && this.opensUp(source.id, row.id)) {
						return fail('forbidden', 'thread.move_exposes')
					}
					target = row
					patch.categoryId = row.id
				}
				if (target.kind === 'stream' && patch.title !== undefined) {
					return invalid(errorDetail('thread.note_untitled'))
				}
				if (source.kind === 'stream' && target.kind !== 'stream' && patch.title === undefined) {
					return invalid(errorDetail('thread.convert_needs_title'))
				}
				if (patch.title !== undefined && !this.can(principal, 'thread.edit', resource)) {
					return denied(principal)
				}
				if ((patch.pinned !== undefined || patch.locked !== undefined) && !moderator) {
					return denied(principal)
				}
				// Being pinned is up to the moderators of the category the thread is in.
				if (
					target.id !== source.id &&
					!this.can(principal, 'thread.moderate', { categoryId: target.id })
				) {
					patch.pinned = false
				}
				if (Object.keys(patch).length === 0) {
					return Result.ok({
						dto: toThreadDto(found.thread, found.author, source.kind),
						event: null,
					})
				}
				if (patch.title !== undefined) {
					const rejected = this.beforeWrite({
						kind: 'thread.update',
						principal,
						categoryId: target.id,
						threadId: found.thread.id,
						title: patch.title,
					})
					if (rejected) return Result.err(rejected)
				}
				const [row] = await tx
					.update(threads)
					.set({
						...patch,
						...(this.isDefaultAnonymous(target) ? { anonymous: true } : {}),
					})
					.where(eq(threads.id, found.thread.id))
					.returning()
				if (!row) return notFound('thread')
				if (target.id !== source.id) {
					// Taken in ID order, so two opposite moves cannot deadlock.
					await tx
						.select({ id: categories.id })
						.from(categories)
						.where(inArray(categories.id, [source.id, target.id]))
						.orderBy(asc(categories.id))
						.for('no key update')
					const sign = sql`case when ${categories.id} = ${target.id} then 1 else -1 end`
					await tx
						.update(categories)
						.set({
							threadCount: sql`${categories.threadCount} + ${sign}`,
							postCount: sql`${categories.postCount} + ${sign} * ${found.thread.replyCount + 1}`,
						})
						.where(inArray(categories.id, [source.id, target.id]))
				}
				const [opening] = await tx
					.select({ id: posts.id, body: posts.body })
					.from(posts)
					.where(and(eq(posts.threadId, found.thread.id), eq(posts.opening, true)))
				const dto = toThreadDto(row, found.author, target.kind)
				return Result.ok({
					dto,
					event: opening
						? {
								kind: 'thread.updated',
								principal,
								anonymous: row.anonymous,
								categoryId: row.categoryId,
								previousCategoryId: source.id,
								threadId: row.id,
								threadRef: dto.ref,
								threadKind: dto.kind,
								postId: opening.id,
								authorId: row.authorId,
								title: row.title,
								body: opening.body,
								pinned: row.pinned,
								locked: row.locked,
								createdAt: row.createdAt.toISOString(),
							}
						: null,
				})
			},
		)
		if (written.isErr()) return Result.err(written.error)
		if (written.value.event) await this.afterWrite(written.value.event)
		return this.extendedResult('thread', principal, written.value.dto)
	}

	/** Whether guests or ordinary members can read `target` but not `source`. */
	private opensUp(source: string, target: string): boolean {
		const readers: Principal[] = [GUEST, { userId: '__member__', roles: ['member'] }]
		const reads = (reader: Principal, categoryId: string) =>
			this.can(reader, 'category.view', { categoryId })
		return readers.some((reader) => reads(reader, target) && !reads(reader, source))
	}

	/** Hides a thread and all of its posts. The rows stay for moderation history. */
	async deleteThread(principal: Principal, threadRef: string): Promise<ForumResult<void>> {
		if (!parseThreadRef(threadRef)) return notFound('thread')
		const deleted = await this.ctx.db.transaction(
			async (tx): Promise<ForumResult<PostAfterWriteEvent>> => {
				const found = await this.claimThread(tx, threadRef)
				if (!found || !this.can(principal, 'thread.view', this.threadResource(found.thread))) {
					return notFound('thread')
				}
				const { thread } = found
				if (!this.can(principal, 'thread.delete', this.threadResource(thread))) {
					return denied(principal)
				}
				await tx
					.update(threads)
					.set({ deletedAt: sql`now()` })
					.where(eq(threads.id, thread.id))
				await tx
					.update(categories)
					.set({
						threadCount: sql`${categories.threadCount} - 1`,
						postCount: sql`${categories.postCount} - ${thread.replyCount + 1}`,
					})
					.where(eq(categories.id, thread.categoryId))
				return Result.ok({
					kind: 'thread.deleted',
					principal,
					anonymous: thread.anonymous,
					categoryId: thread.categoryId,
					threadId: thread.id,
					authorId: thread.authorId,
				})
			},
		)
		if (deleted.isErr()) return Result.err(deleted.error)
		await this.afterWrite(deleted.value)
		return Result.ok()
	}

	// ── Posts ───────────────────────────────────────────────────────────────────────────────

	/** Replies to a thread, or inside a floor of it with `parentId` (see `CreatePostInput`). */
	async createPost(
		principal: Principal,
		input: CreatePostInput,
		publicationId?: string,
	): Promise<ForumResult<PostDto>> {
		const body = validatePostBody(input.body)
		if (!body.ok) return invalid(body.error)
		if (!parseThreadRef(input.threadId)) return notFound('thread')
		if (input.parentId !== undefined && !isEntityId(input.parentId)) return notFound('floor')
		const authorId = principal.userId
		if (authorId !== null) {
			const refused = await this.admit({ kind: 'post.create', principal })
			if (refused) return Result.err(refused)
		}

		const written = await this.ctx.db.transaction(async (tx) => {
			const found = await this.claimThread(tx, input.threadId)
			if (!found || !this.can(principal, 'thread.view', this.threadResource(found.thread))) {
				return notFound('thread')
			}
			const { thread } = found
			if (authorId === null || !this.can(principal, 'post.create', this.threadResource(thread))) {
				return thread.locked && authorId !== null
					? fail('forbidden', 'thread.locked')
					: denied(principal)
			}
			const [by] = await tx.select(author).from(users).where(eq(users.id, authorId))
			if (!by) return denied(GUEST)
			// Where the reply goes: a floor (one level only) or the thread itself.
			let parent: Readonly<{ id: string; authorId: string }> | null = null
			let answered: UserDto | null = null
			if (input.parentId !== undefined) {
				const [target] = await tx
					.select({ post: posts, author })
					.from(posts)
					.innerJoin(users, eq(users.id, posts.authorId))
					.where(and(eq(posts.id, input.parentId), eq(posts.threadId, thread.id)))
				if (!target || target.post.deletedAt !== null) return notFound('floor')
				if (target.post.parentId !== null) {
					const [floor] = await tx
						.select({ id: posts.id, authorId: posts.authorId })
						.from(posts)
						.where(eq(posts.id, target.post.parentId))
					if (!floor) return notFound('floor')
					parent = { id: floor.id, authorId: floor.authorId }
					answered = target.author
				} else if (!target.post.opening) {
					parent = { id: target.post.id, authorId: target.post.authorId }
				}
			}
			const rejected = this.beforeWrite({
				kind: 'post.create',
				principal,
				categoryId: thread.categoryId,
				threadId: thread.id,
				parentId: parent?.id ?? null,
				body: body.value,
			})
			if (rejected) return Result.err(rejected)
			const now = new Date()
			const [updatedThread] = await tx
				.update(threads)
				.set({
					postSeq: sql`${threads.postSeq} + 1`,
					replyCount: sql`${threads.replyCount} + 1`,
					lastPostAt: now,
				})
				.where(eq(threads.id, thread.id))
				.returning({ postSeq: threads.postSeq })
			if (!updatedThread) throw new Error('Thread update returned no row')
			const [post] = await tx
				.insert(posts)
				.values({
					id: publicationId,
					threadId: thread.id,
					number: updatedThread.postSeq,
					parentId: parent?.id ?? null,
					replyToId: answered?.id ?? null,
					authorId,
					body: body.value,
					createdAt: now,
				})
				.returning()
			if (!post) throw new Error('Post insert returned no row')
			await tx
				.update(categories)
				.set({ postCount: sql`${categories.postCount} + 1` })
				.where(eq(categories.id, thread.categoryId))
			return Result.ok({
				row: { post, by, thread, answered },
				event: {
					kind: 'post.created',
					principal,
					anonymous: thread.anonymous,
					scheduled: publicationId !== undefined,
					categoryId: thread.categoryId,
					threadId: thread.id,
					threadRef: formatThreadRef(thread.number, thread.slug),
					threadKind: kindOf(found.category.kind),
					threadAuthorId: thread.authorId,
					threadTitle: thread.title,
					postId: post.id,
					postNumber: post.number,
					parentId: parent?.id ?? null,
					parentAuthorId: parent?.authorId ?? null,
					replyToAuthorId: answered?.id ?? null,
					previousLastPostAt: thread.lastPostAt.toISOString(),
					authorId,
					body: post.body,
					createdAt: post.createdAt.toISOString(),
				} satisfies PostAfterWriteEvent,
			})
		})
		if (written.isErr()) return Result.err(written.error)
		await this.afterWrite(written.value.event)
		// Rendered outside the transaction, which holds the thread's row.
		const { post, by, thread, answered } = written.value.row
		return this.extendedResult(
			'post',
			principal,
			this.toPostDto(principal, post, by, thread, answered),
		)
	}

	/** Replaces a post's body and keeps the previous one as a revision (see `UpdatePostInput`). */
	async updatePost(
		principal: Principal,
		postId: string,
		input: UpdatePostInput,
	): Promise<ForumResult<PostDto>> {
		const body = validatePostBody(input.body)
		if (!body.ok) return invalid(body.error)
		if (!isEntityId(postId)) return notFound('post')
		const editorId = principal.userId
		if (editorId !== null) {
			const refused = await this.admit({ kind: 'post.update', principal })
			if (refused) return Result.err(refused)
		}

		const written = await this.ctx.db.transaction(async (tx) => {
			const found = await this.claimPost(tx, principal, postId)
			if (!found) return notFound('post')
			const { post, thread } = found
			const resource = this.postResource(post, thread)
			if (editorId === null || !this.can(principal, 'post.edit', resource)) {
				return denied(principal)
			}
			if (post.opening) {
				// A note's body keeps the note limit when it is edited.
				const [category] = await tx
					.select({ kind: categories.kind })
					.from(categories)
					.where(eq(categories.id, thread.categoryId))
				const limit = this.noteBodyMax()
				if (category?.kind === 'stream' && bodyLength(body.value) > limit) {
					return invalid(errorDetail('field.too_long', { field: 'content', max: limit }))
				}
			}
			const rejected = this.beforeWrite({
				kind: 'post.update',
				principal,
				categoryId: thread.categoryId,
				threadId: thread.id,
				postId: post.id,
				opening: post.opening,
				body: body.value,
			})
			if (rejected) return Result.err(rejected)
			if (post.body === body.value) {
				return Result.ok({ row: { post, by: found.author, thread }, event: null })
			}
			if (
				input.baseEditedAt !== undefined &&
				input.baseEditedAt !== (post.editedAt?.toISOString() ?? null)
			) {
				return fail('conflict', 'post.edited_meanwhile')
			}
			await tx.insert(postRevisions).values({ postId: post.id, editorId, body: post.body })
			const [row] = await tx
				.update(posts)
				.set({ body: body.value, editedAt: sql`now()` })
				.where(eq(posts.id, post.id))
				.returning()
			if (!row) throw new Error('Post update returned no row')
			return Result.ok({
				row: { post: row, by: found.author, thread },
				event: {
					kind: 'post.updated',
					principal,
					anonymous: thread.anonymous,
					categoryId: thread.categoryId,
					threadId: thread.id,
					threadRef: formatThreadRef(thread.number, thread.slug),
					threadTitle: thread.title,
					postId: row.id,
					postNumber: row.number,
					authorId: row.authorId,
					opening: row.opening,
					body: row.body,
					createdAt: row.createdAt.toISOString(),
					editedAt: (row.editedAt ?? row.createdAt).toISOString(),
				} satisfies PostAfterWriteEvent,
			})
		})
		if (written.isErr()) return Result.err(written.error)
		if (written.value.event) await this.afterWrite(written.value.event)
		const { post, by, thread } = written.value.row
		return this.extendedResult('post', principal, this.toPostDto(principal, post, by, thread))
	}

	/** Hides a reply. The opening post goes away only with its thread. */
	async deletePost(principal: Principal, postId: string): Promise<ForumResult<void>> {
		if (!isEntityId(postId)) return notFound('post')
		const deleted = await this.ctx.db.transaction(
			async (tx): Promise<ForumResult<PostAfterWriteEvent>> => {
				const found = await this.claimPost(tx, principal, postId)
				if (!found) return notFound('post')
				const { post, thread } = found
				if (!this.can(principal, 'post.delete', this.postResource(post, thread))) {
					return denied(principal)
				}
				if (post.opening) return fail('conflict', 'post.opening_undeletable')
				await tx
					.update(posts)
					.set({ deletedAt: sql`now()` })
					.where(eq(posts.id, post.id))
				await tx
					.update(threads)
					.set({ replyCount: sql`${threads.replyCount} - 1` })
					.where(eq(threads.id, thread.id))
				await tx
					.update(categories)
					.set({ postCount: sql`${categories.postCount} - 1` })
					.where(eq(categories.id, thread.categoryId))
				return Result.ok({
					kind: 'post.deleted',
					principal,
					anonymous: thread.anonymous,
					categoryId: thread.categoryId,
					threadId: thread.id,
					postId: post.id,
					authorId: post.authorId,
				})
			},
		)
		if (deleted.isErr()) return Result.err(deleted.error)
		await this.afterWrite(deleted.value)
		return Result.ok()
	}

	// ── Internals ───────────────────────────────────────────────────────────────────────────

	/** The opening posts of the notes in a listing, so a feed can show them as cards. */
	private async noteOpenings(db: Db, list: readonly ThreadDto[]): Promise<OpeningSource[]> {
		return this.openingsOf(
			db,
			list.filter((thread) => thread.kind === 'note').map((thread) => thread.id),
		)
	}

	private async openingsOf(db: Db, noteIds: readonly string[]): Promise<OpeningSource[]> {
		if (noteIds.length === 0) return []
		const rows = await db
			.select({
				threadId: posts.threadId,
				postId: posts.id,
				body: posts.body,
				createdAt: posts.createdAt,
				editedAt: posts.editedAt,
			})
			.from(posts)
			.where(and(inArray(posts.threadId, [...noteIds]), eq(posts.opening, true)))
		return rows.map((row) => ({
			...row,
			createdAt: row.createdAt.toISOString(),
			editedAt: row.editedAt?.toISOString() ?? null,
		}))
	}

	/** The newest visible reply of each listed note, of any floor (楼中楼 included). */
	private async latestRepliesOf(db: Db, notes: readonly ThreadDto[]): Promise<ReplySource[]> {
		if (notes.length === 0) return []
		const rows = await db
			.selectDistinctOn([posts.threadId], {
				threadId: posts.threadId,
				postId: posts.id,
				number: posts.number,
				parentId: posts.parentId,
				author,
				body: posts.body,
				createdAt: posts.createdAt,
				editedAt: posts.editedAt,
			})
			.from(posts)
			.innerJoin(users, eq(users.id, posts.authorId))
			.where(
				and(
					inArray(
						posts.threadId,
						notes.map((note) => note.id),
					),
					eq(posts.opening, false),
					isNull(posts.deletedAt),
				),
			)
			.orderBy(posts.threadId, desc(posts.createdAt), desc(posts.number))
		return rows.map((row) => ({
			...row,
			createdAt: row.createdAt.toISOString(),
			editedAt: row.editedAt?.toISOString() ?? null,
		}))
	}

	/** Renders and extends posts attached to listed threads under `opening` or `latestReply`. */
	private async withAttachedPosts<T extends ThreadDto>(
		principal: Principal,
		list: readonly T[],
		sources: readonly (ReplySource | OpeningSource)[],
		field: 'opening' | 'latestReply',
	): Promise<T[]> {
		if (sources.length === 0) return [...list]
		const threadsById = new Map(list.map((thread) => [thread.id, thread]))
		const drafts: PostDto[] = []
		for (const source of sources) {
			const thread = threadsById.get(source.threadId)
			if (!thread) continue
			const isReply = 'author' in source
			const postAuthor = isReply ? source.author : thread.author
			const resource: ForumResource = {
				categoryId: thread.categoryId,
				threadId: thread.id,
				postId: source.postId,
				authorId: postAuthor.id,
				locked: thread.locked,
			}
			const rendered = this.renderBody(source.body, source.postId)
			drafts.push({
				id: source.postId,
				threadId: thread.id,
				number: isReply ? source.number : 1,
				parentId: isReply ? source.parentId : null,
				replyTo: null,
				author: postAuthor,
				body: source.body,
				bodyHtml: rendered.html,
				bodyFormat: rendered.format,
				createdAt: source.createdAt,
				editedAt: source.editedAt,
				deleted: false,
				can: {
					edit: this.can(principal, 'post.edit', resource),
					delete: isReply && this.can(principal, 'post.delete', resource),
				},
				ext: {},
			})
		}
		const extended = await this.extended('post', principal, drafts)
		const byThread = new Map(extended.map((post) => [post.threadId, post]))
		return list.map((thread) => {
			const attached = byThread.get(thread.id)
			if (!attached) return thread
			return field === 'opening'
				? { ...thread, opening: attached }
				: { ...thread, latestReply: attached }
		})
	}

	private withLatestReplies<T extends ThreadDto>(
		principal: Principal,
		list: readonly T[],
		replies: readonly ReplySource[],
	): Promise<T[]> {
		return this.withAttachedPosts(principal, list, replies, 'latestReply')
	}

	private withOpenings<T extends ThreadDto>(
		principal: Principal,
		list: readonly T[],
		openings: readonly OpeningSource[],
	): Promise<T[]> {
		return this.withAttachedPosts(principal, list, openings, 'opening')
	}

	private threadResource(thread: ThreadRow): ForumResource {
		return {
			categoryId: thread.categoryId,
			threadId: thread.id,
			authorId: thread.authorId,
			locked: thread.locked,
		}
	}

	private postResource(post: PostRow, thread: ThreadRow): ForumResource {
		return {
			categoryId: thread.categoryId,
			threadId: thread.id,
			postId: post.id,
			authorId: post.authorId,
			locked: thread.locked,
		}
	}

	private admit(event: PostAdmitEvent): Promise<ForumError | null> {
		return this.postHooks.admit(event, (error, hookId) =>
			this.ctx.log.error('post admit hook failed; continuing without it', {
				error,
				hookId,
				kind: event.kind,
			}),
		)
	}

	private beforeWrite(event: PostBeforeWriteEvent): ForumError | null {
		return this.postHooks.beforeWrite(event, (error, hookId) =>
			this.ctx.log.error('post beforeWrite hook failed; continuing without it', {
				error,
				hookId,
				kind: event.kind,
			}),
		)
	}

	private async afterWrite(event: PostAfterWriteEvent): Promise<void> {
		await this.listingsChanged()
		// New threads and replies are what the 「N 条新内容」 prompts count.
		if (event.kind === 'thread.created' || event.kind === 'post.created') {
			this.writes += 1
			this.bus.publish(channelsOf(event.categoryId, event.threadId))
		}
		await this.postHooks.afterWrite(event, (error, hookId) =>
			this.ctx.log.error('post afterWrite hook failed', {
				error,
				hookId,
				kind: event.kind,
			}),
		)
	}

	/**
	 * Copies of the user DTOs with extension data attached when any `user` extension contributes
	 * data for them. Users without extension data keep their plain `{ id, displayName }` shape.
	 */
	private async extendedUsers(
		principal: Principal,
		items: readonly UserDto[],
	): Promise<Map<string, UserDto>> {
		const uniqueIds = [...new Set(items.map((item) => item.id))]
		const data = await this.entityExtensions.load(
			'user',
			uniqueIds,
			principal,
			(error, extensionId) =>
				this.ctx.log.error('entity extension failed; serving the page without it', {
					error,
					extensionId,
					entity: 'user',
				}),
		)
		const byId = new Map<string, UserDto>()
		for (const item of items) {
			if (byId.has(item.id)) continue
			const ext = data.get(item.id)
			byId.set(
				item.id,
				ext && Object.keys(ext).length > 0
					? { id: item.id, handle: item.handle, displayName: item.displayName, ext }
					: { id: item.id, handle: item.handle, displayName: item.displayName },
			)
		}
		return byId
	}

	/**
	 * Copies of the DTOs with the data of every registered extension under `ext` (and `author`
	 * enriched with `user` extensions). An extension that fails or is too slow is logged and left
	 * out; the core's own data is never held back by it.
	 */
	private async extended<T extends ThreadDto | PostDto>(
		entity: Exclude<ExtendableEntity, 'user'>,
		principal: Principal,
		items: readonly T[],
	): Promise<T[]> {
		const [data, authors] = await Promise.all([
			this.entityExtensions.load(
				entity,
				items.map((item) => item.id),
				principal,
				(error, extensionId) =>
					this.ctx.log.error('entity extension failed; serving the page without it', {
						error,
						extensionId,
						entity,
					}),
			),
			this.extendedUsers(
				principal,
				items.map((item) => item.author),
			),
		])
		const base = items.map((item) => ({
			...item,
			author: authors.get(item.author.id) ?? item.author,
			ext: data.get(item.id) ?? {},
		}))
		const onFailure = (error: unknown, transformId: string) =>
			this.ctx.log.error('dto transform failed', {
				error,
				transformId,
				entity,
			})
		try {
			if (this.anonymityPolicy) {
				if (entity === 'thread') {
					return await this.dtoTransforms.applyThreads(
						base.filter((item): item is Extract<T, ThreadDto> => !('threadId' in item)),
						principal,
						onFailure,
					)
				}
				return await this.dtoTransforms.applyPosts(
					base.filter((item): item is Extract<T, PostDto> => 'threadId' in item),
					principal,
					onFailure,
				)
			}
		} catch {
			// Already reported. The aliases are out of reach, so nobody is named below.
		}
		// Without the plugin that tells an anonymous thread's members apart they all look the same;
		// the other items of the page are unaffected.
		const threadIdOf = (item: T) => ('threadId' in item ? item.threadId : item.id)
		const anonymous = await this.anonymousThreadIds(base.map(threadIdOf))
		return base.map((item) => (anonymous.has(threadIdOf(item)) ? withoutPeople(item) : item))
	}

	/**
	 * The DTO a write returned, with extension data attached. The write is committed: failing here
	 * would make its author send it again, so without the data it goes out bare and names nobody.
	 */
	private async extendedResult<T extends ThreadDto | PostDto>(
		entity: Exclude<ExtendableEntity, 'user'>,
		principal: Principal,
		written: T,
	): Promise<ForumResult<T>> {
		try {
			const [item] = await this.extended(entity, principal, [written])
			return Result.ok(item ?? written)
		} catch (error) {
			this.ctx.log.error('a saved write could not be extended', { error, entity })
			return Result.ok(withoutPeople(written))
		}
	}

	private toPostDto(
		principal: Principal,
		post: PostRow,
		by: UserDto,
		thread: ThreadRow,
		answered: UserDto | null = null,
	): PostDto {
		const deleted = post.deletedAt !== null
		const resource = this.postResource(post, thread)
		const rendered = deleted ? this.renderBody('', post.id) : this.renderBody(post.body, post.id)
		return {
			id: post.id,
			threadId: post.threadId,
			number: post.number,
			parentId: post.parentId,
			replyTo: answered
				? { id: answered.id, handle: answered.handle, displayName: answered.displayName }
				: null,
			author: { id: by.id, handle: by.handle, displayName: by.displayName },
			body: deleted ? '' : post.body,
			bodyHtml: rendered.html,
			bodyFormat: rendered.format,
			createdAt: post.createdAt.toISOString(),
			editedAt: post.editedAt?.toISOString() ?? null,
			deleted,
			can: {
				edit: !deleted && this.can(principal, 'post.edit', resource),
				delete: !deleted && !post.opening && this.can(principal, 'post.delete', resource),
			},
			ext: {},
		}
	}

	/** A post body as HTML, from the cache when the same source was rendered before. */
	private renderBody(source: string, postId: string): RenderedBody {
		const render = () => {
			let failed = false
			const body = this.contentRenderers.render(source, (error, rendererId) => {
				failed = true
				this.ctx.log.error('content renderer failed; showing the post as plain text', {
					error,
					rendererId,
					postId,
				})
			})
			return { body, failed }
		}
		if (source === '') return render().body
		return this.cache.rendered(
			`${this.renderGeneration}:${digest(source)}`,
			render,
			(error, cacheId) =>
				this.ctx.log.error('cache failed; rendering the post again', { error, cacheId }),
		)
	}

	/**
	 * `findThread` and `findPost` for a write: they hold the thread's row until the transaction ends,
	 * so writes to one thread and to its counters take turns, each seeing what the last one left.
	 */
	private async claimThread(tx: Transaction, threadRef: string) {
		const match = threadMatch(threadRef)
		if (!match) return undefined
		await tx.select({ id: threads.id }).from(threads).where(match).for('no key update')
		return this.findThread(tx, threadRef)
	}

	private async claimPost(tx: Transaction, principal: Principal, postId: string) {
		const threadId = tx.select({ threadId: posts.threadId }).from(posts).where(eq(posts.id, postId))
		await tx
			.select({ id: threads.id })
			.from(threads)
			.where(inArray(threads.id, threadId))
			.for('no key update')
		return this.findPost(tx, principal, postId)
	}

	/** A thread that has not been deleted, with its author and category. */
	private async findThread(db: Db, threadRef: string) {
		const match = threadMatch(threadRef)
		if (!match) return undefined
		const [row] = await db
			.select({ thread: threads, author, category: categories })
			.from(threads)
			.innerJoin(users, eq(users.id, threads.authorId))
			.innerJoin(categories, eq(categories.id, threads.categoryId))
			.where(and(match, isNull(threads.deletedAt)))
		return row
	}

	/** A visible post in a visible thread that the principal may see. */
	private async findPost(db: Db, principal: Principal, postId: string) {
		const [row] = await db
			.select({ post: posts, author, thread: threads, kind: categories.kind })
			.from(posts)
			.innerJoin(users, eq(users.id, posts.authorId))
			.innerJoin(threads, eq(threads.id, posts.threadId))
			.innerJoin(categories, eq(categories.id, threads.categoryId))
			.where(and(eq(posts.id, postId), isNull(posts.deletedAt), isNull(threads.deletedAt)))
		if (!row || !this.can(principal, 'thread.view', this.threadResource(row.thread))) {
			return undefined
		}
		return row
	}
}

// Database schema, tables and migrations for the core plugin.
export { CORE_MIGRATIONS_DIR, coreSchema, coreTables, type CoreTables } from './database.ts'
export type { ForumApi } from './forum-api.ts'

// Plugins shipped in this package beside the core, each still started and stopped on its own.
export {
	createMarkdownRenderer,
	ForumMarkdownPlugin,
	MARKDOWN_RENDERER_ID,
	renderMarkdown,
} from './plugins/markdown.ts'
export { CACHE_CONTRIBUTION_ID, ForumCacheConfig, ForumCachePlugin } from './plugins/cache.ts'

// Plugins merged into this package; each keeps its own folder and the exports of its old package.
export * from './api/index.ts'
export * from './auth/index.ts'
export * from './footer/index.ts'

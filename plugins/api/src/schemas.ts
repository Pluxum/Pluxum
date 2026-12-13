// HTTP contract of the forum API. The static types of these schemas stay aligned with @pluxum/domain.
import { LIMITS, THEME_IDS } from '@pluxum/domain'
import { z } from 'zod'

const paged = { page: z.number(), pageSize: z.number(), total: z.number() }

// Extension data is opaque to the API: each extension owns the shape under its own ID.
const ext = z.record(z.string(), z.unknown())

export const user = z.object({
	id: z.string(),
	handle: z.string(),
	displayName: z.string(),
	ext: ext.optional(),
})

/** A role's ID: built-in (`guest`, `member`, `moderator`, `admin`) or custom. */
const role = z.string()

export const roleDto = z.object({
	id: z.string(),
	name: z.string(),
	weight: z.number(),
	color: z.string().nullable(),
	badge: z.boolean(),
})

const bodyFormat = z.enum(['markdown', 'plain'])
const categoryKind = z.enum(['board', 'stream'])
const threadKind = z.enum(['topic', 'note'])

const categoryFields = {
	id: z.string(),
	slug: z.string(),
	name: z.string(),
	description: z.string(),
	position: z.number(),
	kind: categoryKind,
	threadCount: z.number(),
	postCount: z.number(),
}

export const category = z.object(categoryFields)

/** A category in the list: what the viewer may do there besides seeing it. */
const viewerCategory = z.object({
	...categoryFields,
	can: z.object({ createThread: z.boolean(), reply: z.boolean() }),
})

export const categorySummary = z.object({
	id: z.string(),
	slug: z.string(),
	name: z.string(),
})

/** A post without the replies inside it: a reply itself, or a note's opening post in a list. */
const postFields = {
	id: z.string(),
	threadId: z.string(),
	number: z.number(),
	parentId: z.string().nullable(),
	replyTo: user.nullable(),
	author: user,
	body: z.string(),
	bodyHtml: z.string(),
	bodyFormat,
	createdAt: z.string(),
	editedAt: z.string().nullable(),
	deleted: z.boolean(),
	can: z.object({ edit: z.boolean(), delete: z.boolean() }),
	ext,
}
const innerPost = z.object(postFields)

export const post = z.object({
	...postFields,
	replies: z.object({ items: z.array(innerPost), total: z.number() }).optional(),
})

export const replyPage = z.object({ items: z.array(innerPost), ...paged })

export const postHistory = z.object({
	postId: z.string(),
	versions: z.array(
		z.object({ number: z.number(), body: z.string(), editor: user, createdAt: z.string() }),
	),
})

export const floorLocation = z.object({
	threadRef: z.string(),
	floor: z.number(),
	page: z.number(),
	parentFloor: z.number().nullable(),
})

export const thread = z.object({
	id: z.string(),
	number: z.number(),
	slug: z.string(),
	ref: z.string(),
	categoryId: z.string(),
	kind: threadKind,
	title: z.string(),
	author: user,
	createdAt: z.string(),
	lastPostAt: z.string(),
	replyCount: z.number(),
	pinned: z.boolean(),
	locked: z.boolean(),
	opening: innerPost.optional(),
	latestReply: innerPost.optional(),
	ext,
})

export const recentThread = z.object({
	...thread.shape,
	category: categorySummary,
})

/** Where a post lives: its thread's URL segment and its floor number. */
export const postLocation = z.object({ threadRef: z.string(), postNumber: z.number() })

export const preview = z.object({ bodyHtml: z.string(), bodyFormat })

export const searchHit = z.object({
	postId: z.string(),
	postNumber: z.number(),
	threadId: z.string(),
	threadRef: z.string(),
	categoryId: z.string(),
	opening: z.boolean(),
	title: z.string(),
	snippetHtml: z.string(),
	author: user,
	createdAt: z.string(),
})

export const searchPage = z.object({ items: z.array(searchHit), ...paged })

export const categoryList = z.object({ items: z.array(viewerCategory) })

export const recentThreads = z.object({
	items: z.array(recentThread),
	...paged,
})

export const categoryThreads = z.object({
	category,
	threads: z.object({ items: z.array(thread), ...paged }),
	can: z.object({ createThread: z.boolean() }),
})

export const threadDetail = z.object({
	thread,
	category,
	posts: z.object({ items: z.array(post), ...paged }),
	can: z.object({
		reply: z.boolean(),
		edit: z.boolean(),
		delete: z.boolean(),
		moderate: z.boolean(),
		move: z.boolean(),
	}),
})

export const userProfile = z.object({
	user,
	roles: z.array(role),
	createdAt: z.string(),
	threadCount: z.number(),
	postCount: z.number(),
	threads: z.object({ items: z.array(thread), ...paged }),
	noteCount: z.number(),
	can: z.object({ edit: z.boolean() }),
	ext,
	ghost: z.boolean(),
})

export const meta = z.object({
	viewer: z.object({
		user: user.nullable(),
		roles: z.array(role),
		permissions: z.array(z.string()),
		can: z.object({
			manageCategories: z.boolean(),
			manageRoles: z.boolean(),
			postNote: z.boolean(),
		}),
		following: z.object({ available: z.boolean(), any: z.boolean() }),
	}),
	auth: z.object({
		loginAvailable: z.boolean(),
		provider: z.boolean(),
		providerLabel: z.string().nullable(),
		password: z.boolean(),
	}),
	search: z.object({ available: z.boolean() }),
	limits: z.object({
		categoryNameMax: z.number(),
		threadTitleMax: z.number(),
		postBodyMax: z.number(),
		noteBodyMax: z.number(),
		displayNameMax: z.number(),
		handleMax: z.number(),
	}),
	content: z.object({ format: bodyFormat }),
	stream: categorySummary.nullable(),
	roleList: z.array(roleDto),
	ghostUserId: z.string().nullable(),
	uiSlots: z.array(
		z.object({
			slot: z.enum([
				'post.footer',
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
				'post.embeds',
				'home.sidebar',
				'home.banner',
				'category.badges',
				'thread.header',
				'thread.social',
			]),
			extId: z.string(),
		}),
	),
	site: z.object({
		name: z.string(),
		tagline: z.string(),
		description: z.string(),
		defaultTheme: z.enum(THEME_IDS),
		brand: z.object({
			logo: z.string().nullable(),
			icon: z.string().nullable(),
			social: z.string().nullable(),
		}),
	}),
	footer: z.object({
		groups: z.array(
			z.object({
				title: z.string(),
				links: z.array(z.object({ label: z.string(), href: z.string() })),
			}),
		),
		icons: z.array(
			z.object({
				label: z.string(),
				href: z.string(),
				icon: z.enum(['github', 'rss', 'mail', 'link']),
			}),
		),
		notes: z.array(z.string()),
		siteLinks: z.boolean(),
	}),
})

export const ping = z.object({
	status: z.literal('ok'),
	service: z.literal('forum-api'),
	time: z.string(),
})

// Request bodies only bound sizes here; the forum core owns the actual content rules. The bounds
// are in UTF-16 units and deliberately looser than the core's code-point limits.
const text = (max: number) => z.string().max(max * 2)

export const paging = z.object({
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
})

export const threadQuery = z.object({
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
	/** A top-level floor on the page whose replies are all wanted. */
	expand: z.string().max(10).optional(),
})

export const profileQuery = z.object({
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
	kind: threadKind.optional(),
})

export const paletteCommands = z.array(
	z.object({
		id: z.string(),
		label: z.string(),
		group: z.string(),
		keywords: z.array(z.string()),
		href: z.string(),
		external: z.boolean(),
	}),
)

export const community = z.object({
	members: z.number(),
	newMembers: z.array(user),
	activeMembers: z.array(z.object({ user, posts: z.number() })),
	days: z.number(),
})

export const recentThreadsQuery = z.object({
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
	sort: z.enum(['active', 'new', 'hot']).optional(),
	scope: z.enum(['all', 'following']).optional(),
})

// `since`: the ISO instant the reader's page is current to; the core checks its format.
const longPoll = {
	wait: z
		.string()
		.max(4)
		.regex(/^[0-9]+$/)
		.optional(),
	known: z
		.string()
		.max(4)
		.regex(/^[0-9]+$/)
		.optional(),
}

export const activityQuery = z.object({
	since: z.string().max(40),
	...longPoll,
	/** A category's slug, for its list; omitted for the overview feed. */
	category: z.string().max(200).optional(),
	sort: z.enum(['active', 'new']).optional(),
	scope: z.enum(['all', 'following']).optional(),
})

export const threadActivityQuery = z.object({ since: z.string().max(40), ...longPoll })

export const activity = z.object({ count: z.number() })

export const threadActivity = z.object({
	count: z.number(),
	floor: z.number().nullable(),
})

export const searchQuery = z.object({
	q: text(LIMITS.searchQueryMax).optional(),
	categoryId: z.string().max(64).optional(),
	authorId: z.string().max(64).optional(),
	threadsOnly: z.string().max(10).optional(),
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
})

export const createCategoryBody = z.object({
	name: text(LIMITS.categoryNameMax),
	slug: text(LIMITS.slugMax).optional(),
	description: text(LIMITS.categoryDescriptionMax).optional(),
	position: z.number().int().optional(),
})

export const updateCategoryBody = z.object({
	name: text(LIMITS.categoryNameMax).optional(),
	slug: text(LIMITS.slugMax).optional(),
	description: text(LIMITS.categoryDescriptionMax).optional(),
	position: z.number().int().optional(),
})

export const createThreadBody = z.object({
	anonymous: z.boolean().optional(),
	categoryId: z.string().max(64),
	title: text(LIMITS.threadTitleMax),
	body: text(LIMITS.postBodyMax),
})

export const updateThreadBody = z.object({
	title: text(LIMITS.threadTitleMax).optional(),
	pinned: z.boolean().optional(),
	locked: z.boolean().optional(),
	categoryId: z.string().max(64).optional(),
})

export const postBody = z.object({ body: text(LIMITS.postBodyMax) })

export const createPostBody = z.object({
	body: text(LIMITS.postBodyMax),
	parentId: z.string().max(64).optional(),
})

export const userRoles = z.object({
	roles: z.array(
		z.object({
			roleId: z.string(),
			categoryId: z.string().nullable(),
			expiresAt: z.string().nullable(),
		}),
	),
	assignable: z.array(roleDto),
	canManage: z.boolean(),
})

export const assignRoleBody = z.object({
	/** ISO time the role lapses; absent or null for a lasting one. */
	expiresAt: z.string().max(40).nullable().optional(),
	/** Category ID for a scoped role; absent or null globally. */
	categoryId: z.string().max(64).nullable().optional(),
})

export const unassignRoleQuery = z.object({
	categoryId: z.string().max(64).optional(),
})

export const updateUserBody = z.object({
	displayName: text(LIMITS.displayNameMax).optional(),
	handle: text(LIMITS.handleMax).optional(),
})

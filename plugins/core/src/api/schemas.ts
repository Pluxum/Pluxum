// HTTP request schemas for the forum API. Bounds are in UTF-16 units and deliberately looser than
// the core's code-point limits; the forum core owns the actual content rules.
import { LIMITS } from '@pluxum/domain'
import { z } from 'zod'

const threadKind = z.enum(['topic', 'note'])
const text = (max: number) => z.string().max(max * 2)

const pagingFields = {
	page: z.string().max(10).optional(),
	pageSize: z.string().max(10).optional(),
}

export const paging = z.object(pagingFields)

export const threadQuery = z.object({
	...pagingFields,
	/** A top-level floor on the page whose replies are all wanted. */
	expand: z.string().max(10).optional(),
})

export const profileQuery = z.object({
	...pagingFields,
	kind: threadKind.optional(),
})

export const recentThreadsQuery = z.object({
	...pagingFields,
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

export const searchQuery = z.object({
	q: text(LIMITS.searchQueryMax).optional(),
	categoryId: z.string().max(64).optional(),
	authorId: z.string().max(64).optional(),
	threadsOnly: z.string().max(10).optional(),
	...pagingFields,
})

const categoryI18nSchema = z.record(
	z.string().max(32),
	z.object({
		name: text(LIMITS.categoryNameMax).optional(),
		description: text(LIMITS.categoryDescriptionMax).optional(),
	}),
)

export const createCategoryBody = z.object({
	name: text(LIMITS.categoryNameMax),
	slug: text(LIMITS.slugMax).optional(),
	description: text(LIMITS.categoryDescriptionMax).optional(),
	i18n: categoryI18nSchema.optional(),
	position: z.number().int().optional(),
})

export const updateCategoryBody = z.object({
	name: text(LIMITS.categoryNameMax).optional(),
	slug: text(LIMITS.slugMax).optional(),
	description: text(LIMITS.categoryDescriptionMax).optional(),
	i18n: categoryI18nSchema.optional(),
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

export const updatePostBody = z.object({
	...postBody.shape,
	/** `editedAt` of the version the edit started from; see `UpdatePostInput`. */
	baseEditedAt: z.string().max(40).nullable().optional(),
})

export const postVersionBody = z.object({ hidden: z.boolean() })

export const createPostBody = z.object({
	body: text(LIMITS.postBodyMax),
	parentId: z.string().max(64).optional(),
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

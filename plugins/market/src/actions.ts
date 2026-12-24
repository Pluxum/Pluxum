// The market's part of the forum API: what the pages, other forums and authors' jobs call.
import type { ForumApiService } from '@pluxum/core'
import { failure, type Principal } from '@pluxum/domain'
import type { ForumResult } from '@pluxum/sdk'
import { Result } from 'better-result'
import { z } from 'zod'

import type { MarketCatalog } from './catalog.ts'
import type { MarketContext } from './context.ts'
import {
	Catalog,
	ListingInfo,
	LookupPackage,
	PackageStatus,
	PluginDetail,
	PluginReadme,
	RecallPreview,
	Registered,
	ReviewDesk,
} from './contract.ts'
import type { AuthorListing } from './listing.ts'
import type { PluginReviews } from './review.ts'
import { SAFETY_LIST_FILE, type SafetyListSigner } from './safety-list.ts'
import { ADVISORY_LEVELS, EXT_ID, REASON_MAX, REPORT_MAX } from './shared.ts'

const PackageName = z
	.string()
	.max(214)
	.regex(/^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/)
const PluginId = z.string().max(100)
const Done = z.object({ ok: z.literal(true) })
/** Checked for semver by `PluginReviews`, which says what is wrong with it. */
const FixedIn = z.string().trim().max(256)
const DetailsUrl = z.url({ protocol: /^https$/ }).max(1000)

const SearchInput = z.object({
	q: z.string().trim().max(100).default(''),
	page: z.coerce.number().int().min(1).max(10_000).default(1),
})
const ActionsInput = z.object({ package: PackageName, token: z.string().min(1).max(8192) })
const RecallInput = z.object({
	package: PackageName,
	versions: z.string().trim().min(1).max(1000),
	level: z.enum(ADVISORY_LEVELS),
	reason: z
		.object({ 'zh-CN': z.string().trim().max(REASON_MAX), en: z.string().trim().max(REASON_MAX) })
		.partial()
		.refine((reason) => Boolean(reason['zh-CN'] || reason.en)),
	fixedIn: FixedIn.optional(),
	replacement: PackageName.optional(),
	url: DetailsUrl.optional(),
})

export interface MarketParts {
	readonly ctx: MarketContext
	readonly catalog: MarketCatalog
	readonly listing: AuthorListing
	readonly reviews: PluginReviews
	readonly signer: SafetyListSigner
	readonly mayReview: (principal: Principal) => boolean
}

export function registerMarketActions(api: ForumApiService, parts: MarketParts): void {
	registerPublicActions(api, parts)
	registerAuthorActions(api, parts)
	registerReviewActions(api, parts)
}

function registerPublicActions(
	api: ForumApiService,
	{ ctx, catalog, reviews, signer, mayReview }: MarketParts,
): void {
	api.registerExtFile({
		extId: EXT_ID,
		read: async ({ fileId, ifNoneMatch }) => {
			const list = fileId === SAFETY_LIST_FILE ? await signer.current() : undefined
			if (!list) return Result.err(failure('not_found', 'entity.not_found', { entity: 'file' }))
			const etag = `"${list.sequence}"`
			if (ifNoneMatch?.replace(/^W\//, '') === etag) return Result.ok('not_modified')
			return Result.ok({
				body: new TextEncoder().encode(list.jws),
				contentType: 'application/jose',
				filename: SAFETY_LIST_FILE,
				etag,
			})
		},
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'search',
		method: 'GET',
		login: false,
		input: SearchInput,
		output: Catalog,
		handle: async ({ principal, input }) => {
			const found = await catalog.search(input.q, input.page)
			return Result.ok(
				mayReview(principal) ? { ...found, waiting: await reviews.countWaiting() } : found,
			)
		},
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'plugin',
		method: 'GET',
		login: false,
		input: z.object({ id: PluginId }),
		output: PluginDetail,
		handle: ({ input }) => catalog.detail(input.id),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'readme',
		method: 'GET',
		login: false,
		input: z.object({ id: PluginId }),
		output: PluginReadme,
		handle: ({ input }) => catalog.readme(input.id),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'package-status',
		method: 'GET',
		login: false,
		input: z.object({ package: PackageName }),
		output: PackageStatus,
		handle: ({ input }) => reviews.packageStatus(input.package),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'listing-info',
		method: 'GET',
		login: false,
		input: z.object({}),
		output: ListingInfo,
		handle: () => Promise.resolve(Result.ok({ origin: ctx.origin() })),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'report',
		method: 'POST',
		login: true,
		input: z.object({ id: PluginId, reason: z.string().trim().min(1).max(REPORT_MAX) }),
		output: Done,
		handle: ({ principal, input }) =>
			asUser(principal, (userId) => reviews.report(userId, input.id, input.reason)),
	})
}

/** Called by GitHub Actions; the token says which repository asks. */
function registerAuthorActions(api: ForumApiService, { listing }: MarketParts): void {
	api.registerExtAction({
		extId: EXT_ID,
		action: 'register',
		method: 'POST',
		login: false,
		input: ActionsInput,
		output: Registered,
		handle: ({ input }) => listing.register(input.package, input.token),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'withdraw',
		method: 'POST',
		login: false,
		input: ActionsInput,
		output: Done,
		handle: ({ input }) => listing.withdraw(input.package, input.token),
	})
}

function registerReviewActions(api: ForumApiService, { reviews, mayReview }: MarketParts): void {
	const asReviewer = <T>(
		principal: Principal,
		run: (reviewer: string) => Promise<ForumResult<T>>,
	): Promise<ForumResult<T>> =>
		mayReview(principal)
			? asUser(principal, run)
			: Promise.resolve(Result.err(failure('forbidden', 'permission.denied')))

	api.registerExtAction({
		extId: EXT_ID,
		action: 'desk',
		method: 'GET',
		login: true,
		input: z.object({}),
		output: ReviewDesk,
		handle: ({ principal }) => asReviewer(principal, async () => Result.ok(await reviews.desk())),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'decide',
		method: 'POST',
		login: true,
		input: z.object({
			package: PackageName,
			version: z.string().max(256),
			approve: z.boolean(),
			note: z.string().trim().max(REASON_MAX).optional(),
		}),
		output: Done,
		handle: ({ principal, input }) =>
			asReviewer(principal, (reviewer) => reviews.decide(reviewer, input)),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'package-versions',
		method: 'GET',
		login: true,
		input: z.object({ package: PackageName }),
		output: LookupPackage,
		handle: ({ principal, input }) =>
			asReviewer(principal, () => reviews.lookupPackage(input.package)),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'search-packages',
		method: 'GET',
		login: true,
		input: z.object({ q: z.string().trim().min(1).max(214) }),
		output: z.array(LookupPackage),
		handle: ({ principal, input }) => asReviewer(principal, () => reviews.searchPackages(input.q)),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'preview-recall',
		method: 'GET',
		login: true,
		input: z.object({ package: PackageName, versions: z.string().trim().min(1).max(1000) }),
		output: RecallPreview,
		handle: ({ principal, input }) =>
			asReviewer(principal, () => reviews.previewRecall(input.package, input.versions)),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'recall',
		method: 'POST',
		login: true,
		input: RecallInput,
		output: Done,
		handle: ({ principal, input }) =>
			asReviewer(principal, (reviewer) => reviews.recall(reviewer, input)),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'update-recall',
		method: 'POST',
		login: true,
		input: z.object({
			id: z.string().regex(/^PXA-\d{1,9}$/),
			reason: z
				.object({
					'zh-CN': z.string().trim().max(REASON_MAX),
					en: z.string().trim().max(REASON_MAX),
				})
				.partial()
				.refine((reason) => Boolean(reason['zh-CN'] || reason.en))
				.optional(),
			fixedIn: FixedIn.nullable().optional(),
			replacement: PackageName.nullable().optional(),
			url: DetailsUrl.nullable().optional(),
		}),
		output: Done,
		handle: ({ principal, input }) =>
			asReviewer(principal, (reviewer) =>
				reviews.updateRecall(reviewer, Number(input.id.slice('PXA-'.length)), {
					...(input.reason === undefined ? {} : { reason: input.reason }),
					...(input.fixedIn === undefined ? {} : { fixedIn: input.fixedIn }),
					...(input.replacement === undefined ? {} : { replacement: input.replacement }),
					...(input.url === undefined ? {} : { url: input.url }),
				}),
			),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'withdraw-recall',
		method: 'POST',
		login: true,
		input: z.object({ id: z.string().regex(/^PXA-\d{1,9}$/) }),
		output: Done,
		handle: ({ principal, input }) =>
			asReviewer(principal, (reviewer) =>
				reviews.withdrawRecall(reviewer, Number(input.id.slice('PXA-'.length))),
			),
	})
	api.registerExtAction({
		extId: EXT_ID,
		action: 'resolve-report',
		method: 'POST',
		login: true,
		input: z.object({ id: z.uuid() }),
		output: Done,
		handle: ({ principal, input }) =>
			asReviewer(principal, (reviewer) => reviews.resolveReport(reviewer, input.id)),
	})
}

function asUser<T>(
	principal: Principal,
	run: (userId: string) => Promise<ForumResult<T>>,
): Promise<ForumResult<T>> {
	return principal.userId === null
		? Promise.resolve(Result.err(failure('unauthenticated', 'auth.required')))
		: run(principal.userId)
}

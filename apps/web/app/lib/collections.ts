// Collections (Pluxum Collections): the shapes its ext actions answer.
import type { RecentThreadDto } from '@pluxum/domain'

export const COLLECTIONS_EXT_ID = 'forum-collections'
/** The plugin's limits, as its server checks them. */
export const COLLECTION_NAME_MAX = 30
export const COLLECTION_DESCRIPTION_MAX = 200

export type CollectionSummary = Readonly<{
	id: string
	name: string
	description: string
	public: boolean
	items: number
	followers: number
	updatedAt: string
}>

/** One of the reader's own collections, and whether it holds the thread asked about. */
export type OwnCollection = Readonly<{
	id: string
	name: string
	public: boolean
	items: number
	contains: boolean
}>

export type CollectionPageDto = Readonly<{
	collection: CollectionSummary &
		Readonly<{
			owner: Readonly<{ id: string; handle: string; displayName: string }> | null
			mine: boolean
			followed: boolean
		}>
	items: RecentThreadDto[]
	page: number
	pageSize: number
	total: number
}>

const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null

function isSummary(value: unknown): value is CollectionSummary {
	return (
		record(value) &&
		typeof value.id === 'string' &&
		typeof value.name === 'string' &&
		typeof value.description === 'string' &&
		typeof value.public === 'boolean' &&
		typeof value.items === 'number' &&
		typeof value.followers === 'number'
	)
}

function isOwn(value: unknown): value is OwnCollection {
	return (
		record(value) &&
		typeof value.id === 'string' &&
		typeof value.name === 'string' &&
		typeof value.public === 'boolean' &&
		typeof value.items === 'number' &&
		typeof value.contains === 'boolean'
	)
}

const itemsOf = (body: unknown): unknown[] =>
	record(body) && Array.isArray(body.items) ? body.items : []

/** The collections in an ext answer (`{ items }`); plugin data crosses the API untyped. */
export const collectionSummariesOf = (body: unknown): CollectionSummary[] =>
	itemsOf(body).filter(isSummary)

export const ownCollectionsOf = (body: unknown): OwnCollection[] => itemsOf(body).filter(isOwn)

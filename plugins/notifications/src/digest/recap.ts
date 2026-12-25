import type { ForumApi, ThreadSpanActivity } from '@pluxum/core'
import {
	markdownExcerpt,
	readThroughOf,
	type CategoryI18n,
	type Principal,
	type RecentThreadDto,
	type UserDto,
} from '@pluxum/domain'
import { isNews, pickHighlights, rankActivity } from './rank.ts'

/** Ranked threads looked up per section; some fall out as read or repeated. */
const CANDIDATES = 30
const NOTE_TITLE_CHARS = 40

/** One thread of a recap: what happened in it, and a line to tell it by. */
export type RecapItem = Readonly<{
	threadId: string
	threadRef: string
	/** The opening words for a note; empty when it has none. */
	title: string
	category: Readonly<{ slug: string; name: string; i18n?: CategoryI18n }>
	/** Started during the span. */
	started: boolean
	newReplies: number
	directReplies: number
	people: number
	/** The first floor written during the span. */
	firstFloor: number
	/** Whose words `excerpt` holds: the latest reply in the member's threads, else the opening. */
	speaker: UserDto
	excerpt: string
}>

export type Recap = Readonly<{ involved: RecapItem[]; highlights: RecapItem[] }>

type Source = Pick<ForumApi, 'threadActivityBetween' | 'getThreadSummaries' | 'listPostsSince'>

type Candidate = Readonly<{
	activity: ThreadSpanActivity
	thread: RecentThreadDto
	title: string
	categoryId: string
}>

/**
 * What `principal` missed between `since` and `until` and has not read yet: threads they take part
 * in, then ones worth a look, each at most `limit`. Everything comes through the core as that
 * member sees it, so hidden categories stay out and anonymous authors stay anonymous.
 */
export async function buildRecap(
	forum: Source,
	principal: Principal,
	span: Readonly<{ since: Date; until: Date }>,
	options: Readonly<{ limit: number; excerptChars: number }>,
): Promise<Recap> {
	const ranked = rankActivity(await forum.threadActivityBetween(principal, span.since, span.until))
	const shortlist = [
		...ranked.involved.slice(0, CANDIDATES),
		...ranked.highlights.slice(0, CANDIDATES),
	]
	if (shortlist.length === 0) return { involved: [], highlights: [] }
	const threads = new Map(
		(
			await forum.getThreadSummaries(
				principal,
				shortlist.map((activity) => activity.threadId),
			)
		).map((thread) => [thread.id, thread]),
	)
	const candidates = (list: readonly ThreadSpanActivity[]): Candidate[] =>
		list.slice(0, CANDIDATES).flatMap((activity) => {
			const thread = threads.get(activity.threadId)
			if (!thread || !isNews(activity, readThroughOf(thread))) return []
			const title =
				thread.kind === 'note'
					? markdownExcerpt(thread.opening?.body ?? '', NOTE_TITLE_CHARS)
					: thread.title
			return [{ activity, thread, title, categoryId: thread.categoryId }]
		})

	const itemOf = async (candidate: Candidate, latest: boolean): Promise<RecapItem> => {
		const { activity, thread, title } = candidate
		// A note's opening words are its title already, so it is told by its latest reply too.
		const floor =
			latest || thread.kind === 'note' ? (activity.newReplies > 0 ? activity.lastFloor : null) : 1
		const found =
			floor === null ? null : await forum.listPostsSince(principal, thread.ref, floor - 1, 1)
		const post = found?.isOk() === true ? found.value[0] : undefined
		return {
			threadId: thread.id,
			threadRef: thread.ref,
			title,
			category: {
				slug: thread.category.slug,
				name: thread.category.name,
				...(thread.category.i18n ? { i18n: thread.category.i18n } : {}),
			},
			started: activity.started,
			newReplies: activity.newReplies,
			directReplies: activity.directReplies,
			people: activity.people,
			firstFloor: activity.firstFloor,
			speaker: post?.author ?? thread.author,
			excerpt: post === undefined ? '' : markdownExcerpt(post.body, options.excerptChars),
		}
	}
	const [involved, highlights] = await Promise.all([
		Promise.all(
			candidates(ranked.involved)
				.slice(0, options.limit)
				.map((candidate) => itemOf(candidate, true)),
		),
		Promise.all(
			pickHighlights(candidates(ranked.highlights), options.limit).map((candidate) =>
				itemOf(candidate, false),
			),
		),
	])
	return { involved, highlights }
}

/**
 * Whether a recap says enough to interrupt someone: anything in their own threads does, highlights
 * only from `minHighlights` on.
 */
export function isWorthShowing(recap: Recap, minHighlights: number): boolean {
	return recap.involved.length > 0 || recap.highlights.length >= minHighlights
}

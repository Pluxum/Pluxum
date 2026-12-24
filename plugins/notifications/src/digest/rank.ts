import type { ThreadSpanActivity } from '@pluxum/core'

/** One category takes at most this many of the highlights while others have something to show. */
const HIGHLIGHTS_PER_CATEGORY = 2

/**
 * How much a thread the member takes part in matters to them. Someone answering them comes first,
 * then their own threads, then how many people are talking. Counts go through a logarithm, so a
 * long exchange between two people does not bury everything else.
 */
export function involvementScore(activity: ThreadSpanActivity): number {
	return (
		4 * Math.log1p(activity.directReplies) +
		2 * Math.log1p(activity.people) +
		Math.log1p(activity.newReplies) +
		(activity.own ? 2 : 0)
	)
}

/**
 * How much a thread the member has no part in is worth showing them; 0 for not at all. Only what
 * happened while they were away counts: people first, then replies, and likes only for a thread
 * started in that time, since a thread's likes carry no date. Following its author or category, or
 * writing in that category, raises it.
 *
 * A new thread by someone or in a category they follow always qualifies. Anything else needs at
 * least two people and two replies or likes, so a quiet week has no highlights at all.
 */
export function highlightScore(activity: ThreadSpanActivity): number {
	const engagement = activity.started ? activity.engagement : 0
	const followedStart = activity.started && activity.followed !== null
	const discussed = activity.people >= 2 && activity.newReplies + engagement >= 2
	if (!followedStart && !discussed) return 0
	return (
		(2 * Math.log1p(activity.people) + Math.log1p(activity.newReplies) + Math.log1p(engagement)) *
		(activity.started ? 1.2 : 1) *
		(activity.followed === 'author' ? 1.6 : activity.followed === 'category' ? 1.3 : 1) *
		(activity.familiar ? 1.2 : 1)
	)
}

export type RankedActivity = Readonly<{
	/** Threads the member started or wrote in, that others have replied to. */
	involved: ThreadSpanActivity[]
	/** Threads they have no part in. */
	highlights: ThreadSpanActivity[]
}>

/** The threads that score at all, the best first; the latest activity breaks a tie. */
function rankedBy(
	score: (activity: ThreadSpanActivity) => number,
	list: readonly ThreadSpanActivity[],
): ThreadSpanActivity[] {
	return list
		.map((activity) => ({ activity, score: score(activity) }))
		.filter((entry) => entry.score > 0)
		.toSorted(
			(a, b) =>
				b.score - a.score ||
				b.activity.lastAt.localeCompare(a.activity.lastAt) ||
				a.activity.threadId.localeCompare(b.activity.threadId),
		)
		.map((entry) => entry.activity)
}

/** Splits a span's activity by what the member has to do with it, the best of each first. */
export function rankActivity(activities: readonly ThreadSpanActivity[]): RankedActivity {
	return {
		involved: rankedBy(
			involvementScore,
			activities.filter((activity) => activity.joined && activity.newReplies > 0),
		),
		highlights: rankedBy(
			highlightScore,
			activities.filter((activity) => !activity.joined),
		),
	}
}

/**
 * The first `limit` of a ranked list, without a second thread of the same title, and spread over
 * categories: one holds more than its share only when the others cannot fill the list.
 */
export function pickHighlights<T extends Readonly<{ title: string; categoryId: string }>>(
	ranked: readonly T[],
	limit: number,
): T[] {
	const titles = new Set<string>()
	const distinct = ranked.filter((item) => {
		const title = item.title.normalize('NFKC').replaceAll(/\s+/gu, ' ').trim().toLowerCase()
		// Notes have no title.
		if (title === '') return true
		if (titles.has(title)) return false
		titles.add(title)
		return true
	})
	const taken = new Map<string, number>()
	const picked = new Set<T>()
	for (const item of distinct) {
		const count = taken.get(item.categoryId) ?? 0
		if (picked.size >= limit || count >= HIGHLIGHTS_PER_CATEGORY) continue
		taken.set(item.categoryId, count + 1)
		picked.add(item)
	}
	for (const item of distinct) if (picked.size < limit) picked.add(item)
	return distinct.filter((item) => picked.has(item))
}

/** The span's activity in one thread that `readThrough` (ISO) does not cover yet. */
export function isNews(activity: ThreadSpanActivity, readThrough: string | undefined): boolean {
	return readThrough === undefined || activity.lastAt > readThrough
}

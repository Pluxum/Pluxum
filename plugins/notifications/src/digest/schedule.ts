// When a recap card opens and when a digest mail goes out. Pure, so the rules read in one place.

export const HOUR_MS = 3_600_000
export const DAY_MS = 24 * HOUR_MS

/** An open card goes away by itself this long after the return. */
export const CARD_LIFETIME_MS = DAY_MS
/** Cards look back, and mails report on, no further than this. */
export const SPAN_MAX_MS = 30 * DAY_MS
/** After this many mails without a visit, there are no more until the member comes back. */
export const UNANSWERED_MAX = 3

type Instant = Date | null | undefined

/** Whether someone last here at `lastSeenAt` has been away long enough, and long after a card. */
export function opensCard(
	state: Readonly<{ lastSeenAt: Instant; lastRecapAt: Instant }>,
	rules: Readonly<{ awayMs: number; cooldownMs: number }>,
	now: number,
): boolean {
	if (!state.lastSeenAt || now - state.lastSeenAt.getTime() < rules.awayMs) return false
	return !state.lastRecapAt || now - state.lastRecapAt.getTime() >= rules.cooldownMs
}

/**
 * The instant a digest mail reports from, or null when none is due. Nobody who still visits gets
 * one, and each mail that brought nobody back doubles the wait: by default at 7, 21 and 49 days
 * away, then never.
 */
export function mailDueSince(
	state: Readonly<{ lastSeenAt: Date; lastEmailedAt: Instant; unansweredEmails: number }>,
	awayMs: number,
	now: number,
): Date | null {
	const seen = state.lastSeenAt.getTime()
	if (now - seen < awayMs || state.unansweredEmails >= UNANSWERED_MAX) return null
	const emailed = state.lastEmailedAt?.getTime() ?? 0
	if (now - emailed < awayMs * 2 ** state.unansweredEmails) return null
	return new Date(Math.max(seen, emailed, now - SPAN_MAX_MS))
}

/** The hour of the day (0 to 23) at `now` in `timeZone`. */
export function hourIn(timeZone: string, now: number): number {
	return Number(
		new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(now),
	)
}

export function isTimeZone(value: string): boolean {
	try {
		return new Intl.DateTimeFormat('en-US', { timeZone: value }) instanceof Intl.DateTimeFormat
	} catch {
		return false
	}
}

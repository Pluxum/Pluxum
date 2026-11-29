// Polls (Pluxum Polls): the plugin's limits and the poll a composer carries until it is posted.

export const POLLS_EXT_ID = 'forum-polls'
/** The plugin's limits, as its server checks them. */
export const POLL_OPTIONS_MIN = 2
export const POLL_OPTIONS_MAX = 10
export const POLL_OPTION_MAX = 50
export const POLL_QUESTION_MAX = 100
/** A poll can be added this long after its thread was started. */
export const POLL_CREATE_WINDOW_MS = 10 * 60_000
/** Closing times offered, in days from posting. */
export const POLL_DAYS = [1, 3, 7, 30] as const

/** A poll being written: `days` until it closes, or null for never. */
export type PollDraft = Readonly<{
	question: string
	options: readonly string[]
	multiple: boolean
	publicVoters: boolean
	days: number | null
}>

/** What `ext/forum-polls/create` takes for a draft posted at `now` (without the thread). */
export function pollRequestOf(draft: PollDraft, now: number) {
	return {
		question: draft.question,
		options: [...draft.options],
		multiple: draft.multiple,
		publicVoters: draft.publicVoters,
		...(draft.days === null
			? {}
			: { closesAt: new Date(now + draft.days * 86_400_000).toISOString() }),
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

/** The draft a composer's hidden `poll` field holds, or null when it holds none (or nonsense). */
export function pollDraftOf(raw: string): PollDraft | null {
	if (raw === '') return null
	let value: unknown
	try {
		value = JSON.parse(raw)
	} catch {
		return null
	}
	if (!isRecord(value)) return null
	const { question, options, multiple, publicVoters, days } = value
	if (
		typeof question !== 'string' ||
		!Array.isArray(options) ||
		!options.every((option) => typeof option === 'string') ||
		typeof multiple !== 'boolean' ||
		typeof publicVoters !== 'boolean' ||
		(days !== null && typeof days !== 'number')
	) {
		return null
	}
	return { question, options, multiple, publicVoters, days }
}

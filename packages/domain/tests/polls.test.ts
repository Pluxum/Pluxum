import { describe, expect, it } from 'vitest'
import { pollDraftOf, pollRequestOf, type PollDraft } from '../src/index.ts'

const draft: PollDraft = {
	question: 'Tea or coffee?',
	options: ['tea', 'coffee'],
	multiple: false,
	publicVoters: true,
	days: 3,
}

describe('polls', () => {
	it('reads a composer draft back and refuses nonsense', () => {
		expect(pollDraftOf(JSON.stringify(draft))).toEqual(draft)
		expect(pollDraftOf('')).toBeNull()
		expect(pollDraftOf('{')).toBeNull()
		expect(pollDraftOf(JSON.stringify({ ...draft, options: [1] }))).toBeNull()
	})

	it('turns a draft into a create request with an optional closing time', () => {
		const now = Date.UTC(2026, 0, 1)
		expect(pollRequestOf(draft, now).closesAt).toBe(new Date(now + 3 * 86_400_000).toISOString())
		expect(pollRequestOf({ ...draft, days: null }, now)).not.toHaveProperty('closesAt')
	})
})

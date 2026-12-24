import type { ThreadSpanActivity } from '@pluxum/core'
import { describe, expect, it } from 'vitest'
import { highlightScore, isNews, pickHighlights, rankActivity } from '../../src/digest/rank.ts'
import { DAY_MS, hourIn, mailDueSince, opensCard, SPAN_MAX_MS } from '../../src/digest/schedule.ts'

const NOW = Date.UTC(2026, 11, 24, 12)
const ago = (days: number) => new Date(NOW - days * DAY_MS)

function activity(threadId: string, set: Partial<ThreadSpanActivity> = {}): ThreadSpanActivity {
	return {
		threadId,
		categoryId: 'talk',
		started: false,
		own: false,
		joined: false,
		newReplies: 0,
		directReplies: 0,
		people: 1,
		engagement: 0,
		firstFloor: 2,
		lastFloor: 2,
		lastAt: ago(1).toISOString(),
		followed: null,
		familiar: false,
		...set,
	}
}

describe('rankActivity', () => {
	it('prefers many people over one person writing a lot, and drops what nobody discussed', () => {
		const { highlights, involved } = rankActivity([
			activity('monologue', { newReplies: 45, people: 1 }),
			activity('duel', { newReplies: 30, people: 2 }),
			activity('crowd', { newReplies: 9, people: 8 }),
			activity('silent', { started: true }),
		])
		expect(highlights.map((entry) => entry.threadId)).toEqual(['crowd', 'duel'])
		expect(involved).toEqual([])
	})

	it('does not count the likes an old thread gathered before', () => {
		expect(highlightScore(activity('old', { engagement: 50, newReplies: 1, people: 2 }))).toBe(0)
		expect(
			highlightScore(activity('new', { engagement: 50, newReplies: 1, people: 2, started: true })),
		).toBeGreaterThan(0)
	})

	it('shows a new thread by someone the member follows before anyone replies', () => {
		const started = activity('followed', { started: true, followed: 'author' })
		expect(rankActivity([started]).highlights).toEqual([started])
	})

	it('puts answers to the member first among their threads', () => {
		const { involved } = rankActivity([
			activity('busy', { joined: true, newReplies: 12, people: 3 }),
			activity('answered', { joined: true, newReplies: 2, people: 1, directReplies: 2 }),
			activity('read-only', { joined: true }),
		])
		expect(involved.map((entry) => entry.threadId)).toEqual(['answered', 'busy'])
	})
})

const item = (id: string, title: string, categoryId: string) => ({ id, title, categoryId })

describe('pickHighlights', () => {
	it('drops repeated titles and spreads over categories', () => {
		const picked = pickHighlights(
			[
				item('1', '天气测试：热闹', 'a'),
				item('2', ' 天气测试:热闹', 'a'),
				item('3', '第二篇', 'a'),
				item('4', '第三篇', 'a'),
				item('5', '别处', 'b'),
			],
			3,
		)
		expect(picked.map((entry) => entry.id)).toEqual(['1', '3', '5'])
	})

	it('fills up from one category when the others have nothing', () => {
		const list = ['1', '2', '3'].map((id) => item(id, '', 'a'))
		expect(pickHighlights(list, 3)).toEqual(list)
	})
})

it('treats only activity after the read position as news', () => {
	const entry = activity('t', { lastAt: ago(2).toISOString() })
	expect(isNews(entry, undefined)).toBe(true)
	expect(isNews(entry, ago(3).toISOString())).toBe(true)
	expect(isNews(entry, ago(1).toISOString())).toBe(false)
})

describe('opensCard', () => {
	const rules = { awayMs: 3 * DAY_MS, cooldownMs: 7 * DAY_MS }

	it('needs a long absence and a distance from the last card', () => {
		const at = (seen: number, recap: number | null) =>
			opensCard(
				{ lastSeenAt: ago(seen), lastRecapAt: recap === null ? null : ago(recap) },
				rules,
				NOW,
			)
		expect(at(1, null)).toBe(false)
		expect(at(3, null)).toBe(true)
		expect(at(4, 5)).toBe(false)
		expect(at(4, 8)).toBe(true)
		expect(opensCard({ lastSeenAt: null, lastRecapAt: null }, rules, NOW)).toBe(false)
	})
})

const due = (seen: number, emailed: number | null, unansweredEmails: number) =>
	mailDueSince(
		{
			lastSeenAt: ago(seen),
			lastEmailedAt: emailed === null ? null : ago(emailed),
			unansweredEmails,
		},
		7 * DAY_MS,
		NOW,
	)

describe('mailDueSince', () => {
	it('never mails someone who visits, however long ago the last mail was', () => {
		expect(due(1, 90, 0)).toBeNull()
		expect(due(7, null, 0)).toEqual(ago(7))
	})

	it('doubles the wait after each unanswered mail and stops after three', () => {
		expect(due(20, 13, 1)).toBeNull()
		expect(due(21, 14, 1)).toEqual(ago(14))
		expect(due(48, 27, 2)).toBeNull()
		expect(due(49, 28, 2)).toEqual(ago(28))
		expect(due(400, 300, 3)).toBeNull()
	})

	it('looks back a month at most', () => {
		expect(due(200, null, 0)).toEqual(new Date(NOW - SPAN_MAX_MS))
	})
})

it('reads the hour in a time zone', () => {
	expect(hourIn('Asia/Shanghai', Date.UTC(2026, 0, 1, 1))).toBe(9)
	expect(hourIn('Asia/Shanghai', Date.UTC(2026, 0, 1, 16))).toBe(0)
})

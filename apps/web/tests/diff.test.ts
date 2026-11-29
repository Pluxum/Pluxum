import { describe, expect, it } from 'vitest'

import { diffText, type DiffPart } from '../app/lib/diff'

const sideOf = (parts: readonly DiffPart[], drop: DiffPart['kind']) =>
	parts
		.filter((part) => part.kind !== drop)
		.map((part) => part.text)
		.join('')

describe('diffText', () => {
	it('always rebuilds both texts', () => {
		const samples = [
			['line one\nline two\n', 'line one\nline 2\nline three\n'],
			['# 标题\n\n第一段，有错字。\n', '# 标题\n\n第一段，没有错字了！\n\n新的一段'],
			['a b c d e f', 'f e d c b a'],
			['**bold** _it_', '__bold__ *it* `code`'],
		] as const
		for (const [before, after] of samples) {
			const parts = diffText(before, after)
			expect(sideOf(parts, 'added')).toBe(before)
			expect(sideOf(parts, 'removed')).toBe(after)
		}
	})

	it('falls back on large rewrites and still rebuilds both texts', () => {
		const before = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ')
		const after = Array.from({ length: 3000 }, (_, i) => `x${i}`).join(' ')
		const parts = diffText(before, after)
		expect(sideOf(parts, 'added')).toBe(before)
		expect(sideOf(parts, 'removed')).toBe(after)
	})
})

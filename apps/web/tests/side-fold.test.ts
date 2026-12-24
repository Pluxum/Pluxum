// @vitest-environment node
// The columns a visitor folded away: one cookie, one answer per page.
import { describe, expect, it } from 'vitest'

import {
	isSideFolded,
	sideFoldFromRequest,
	sideFoldKey,
	withSideToggled,
} from '../app/lib/side-fold'

describe('folded side columns', () => {
	it('remembers a page by its section, and a nested column by its page', () => {
		expect(sideFoldKey('/messages/8f1c')).toBe('messages')
		expect(sideFoldKey('/admin/plugins')).toBe('admin')
		expect(sideFoldKey('/admin/plugins', true)).toBe('admin-plugins')
		expect(sideFoldKey('/admin/market/p/katex', true)).toBe('admin-market')
		// Nothing that would end the cookie or its entry.
		expect(sideFoldKey('/a;b.c=d')).toBe('abcd')
	})

	it('folds and opens one column without touching the others', () => {
		const both = withSideToggled(withSideToggled('', 'messages'), 'admin')
		expect(both).toBe('messages.admin')
		expect(isSideFolded(both, 'admin')).toBe(true)
		expect(isSideFolded(both, 'admin-plugins')).toBe(false)
		expect(withSideToggled(both, 'messages')).toBe('admin')
	})

	it('reads the choice from the request, so the page arrives folded', () => {
		const request = new Request('https://forum.example/', {
			headers: { cookie: 'forum_rail=mini; forum_side_folded=messages.admin' },
		})
		expect(sideFoldFromRequest(request)).toBe('messages.admin')
		expect(sideFoldFromRequest(new Request('https://forum.example/'))).toBe('')
	})
})

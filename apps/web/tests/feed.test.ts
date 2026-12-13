import { describe, expect, it } from 'vitest'

import { escapeXml } from '../app/lib/feed'

describe('feed helpers', () => {
	it('escapes markup and drops characters XML cannot hold', () => {
		expect(escapeXml(`<a href="x">Tom & 'Jerry'</a>\u0001`)).toBe(
			'&lt;a href=&quot;x&quot;&gt;Tom &amp; &apos;Jerry&apos;&lt;/a&gt;',
		)
	})
})

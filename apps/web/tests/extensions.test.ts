import { describe, expect, it } from 'vitest'

import { isExtensionRunning, runningExtensionSet } from '../app/lib/extensions'

describe('running extensions', () => {
	it('reads /meta.extensions, slots or not', () => {
		const meta = { extensions: ['forum-tags', 'forum-pages-only'] }
		expect(isExtensionRunning(meta, 'forum-tags')).toBe(true)
		expect(isExtensionRunning(meta, 'forum-pages-only')).toBe(true)
		expect(isExtensionRunning(meta, 'forum-solved')).toBe(false)
		expect(isExtensionRunning(null, 'forum-tags')).toBe(false)
		expect(isExtensionRunning(undefined, 'forum-tags')).toBe(false)
		expect([...runningExtensionSet(meta)]).toEqual(['forum-tags', 'forum-pages-only'])
		expect(runningExtensionSet(null).size).toBe(0)
	})
})

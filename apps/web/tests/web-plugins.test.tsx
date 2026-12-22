import { webPlugins } from '@pluxum/posts/web'
import { describe, expect, it } from 'vitest'

import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'

describe('built-in plugin web entries', () => {
	it('posts serves forum-reactions in post.reactions', () => {
		expect(typeof webPlugins['forum-reactions']?.slots?.['post.reactions']).toBe('function')
	})

	it('the host loader registers specs by extension ID', async () => {
		await loadWebPlugins()
		expect(typeof webPluginSpec('forum-reactions')?.slots?.['post.reactions']).toBe('function')
		expect(webPluginSpec('no-such-extension')).toBeUndefined()
	})
})

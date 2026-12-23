// A plugin says with `engine` what it needs, which only works when additions move the version.
import { describe, expect, it } from 'vitest'

import { PLUGIN_API_VERSION } from '../src/index'
import { CORE_SLOTS } from '../src/web'

describe('plugin API version', () => {
	// A failure here means the slots changed: move PLUGIN_API_VERSION (minor for a new slot, major
	// for one that is gone), note it in its comment, then update both values below.
	it('moves together with the slots', () => {
		expect({ version: PLUGIN_API_VERSION, slots: CORE_SLOTS.toSorted() }).toEqual({
			version: '1.2.0',
			slots: [
				'category.badges',
				'category.header',
				'composer.editor',
				'composer.toolbar',
				'home.banner',
				'home.sidebar',
				'post.actions',
				'post.after',
				'post.before',
				'post.embeds',
				'post.footer',
				'post.reactions',
				'shell.actions',
				'shell.notice',
				'thread.badges',
				'thread.header',
				'thread.sidebar',
				'thread.view',
				'user.header',
				'user.manage',
				'user.profile.tabs',
			],
		})
	})
})

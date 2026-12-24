// The overview's feed as the list beside a thread opened from it (`/home/t/:id`).
import { describe, expect, it } from 'vitest'

import { homeFeedOf, homeThreadHref, isHomePath } from '../app/lib/home'
import { resolveStage, stageDetailHref } from '../app/lib/stage'
import { handle } from '../app/routes/home-list'
import { handle as threadHandle } from '../app/routes/thread'
import { matchedIds } from './fixtures/page-harness'

const stageOf = (href: string) =>
	resolveStage(
		[
			{ id: 'routes/home-list', pathname: '/home', handle },
			{ id: 'routes/home-thread', pathname: '/home/t/7', handle: threadHandle },
		],
		new URL(href, 'http://localhost'),
	)

describe('a thread opened from the overview', () => {
	it('has a route of its own, beside the short link and the category’s', () => {
		expect(matchedIds('/home/t/7')).toEqual([
			'routes/forum-stage',
			'routes/home-list',
			'routes/home-thread',
		])
		expect(matchedIds('/t/7')).toEqual(['routes/thread-shortlink'])
	})

	it('carries the feed and its page into the thread', () => {
		expect(homeThreadHref({ tab: 'latest', order: 'active' }, 1, '7')).toBe('/home/t/7')
		expect(homeThreadHref({ tab: 'hot', order: 'active' }, 3, '7')).toBe(
			'/home/t/7?tab=hot&cpage=3',
		)
		const href = homeThreadHref({ tab: 'latest', order: 'new' }, 1, '7')
		expect(homeFeedOf(new URL(href, 'http://localhost'), undefined)).toEqual({
			tab: 'latest',
			order: 'new',
		})
	})

	it('closes to the overview it was opened from, and opens others beside the same feed', () => {
		// `page` is the thread's own; the list's is `cpage`.
		const stage = stageOf('/home/t/7?tab=hot&cpage=3&page=2')
		expect(stage).toMatchObject({ depth: 2, listHref: '/?tab=hot&page=3' })
		expect(stageDetailHref(stage, '8')).toBe('/home/t/8?tab=hot&cpage=3')
		expect(stageOf('/home/t/7').listHref).toBe('/')
	})

	it('counts as the overview in the navigation', () => {
		expect(['/', '/home/t/7', '/homes', '/c/a/t/7', undefined].map(isHomePath)).toEqual([
			true,
			true,
			false,
			false,
			false,
		])
	})
})

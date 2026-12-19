// Frontend entry of @pluxum/posts: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { ForwardAction, QuoteCards, QuotedBySidebar } from './quotes/web/quotes.tsx'
import {
	AnnotationFooter,
	AnnotationLayer,
	AnnotationToggle,
} from './annotations/web/annotations.tsx'
import { ForkAction, ForkedFromBanner, ForkedToFooter } from './forks/web/forks.tsx'
import { HotTags } from './tags/web/hot-tags.tsx'
import { tagPage } from './tags/web/tag-page.tsx'
import { collectionPage } from './collections/web/collection-page.tsx'
import { ProfileCollections, SaveAction } from './collections/web/collections.tsx'
import {
	AwardBountyAction,
	BountyBadge,
	BountyBanner,
	BountyToolbarButton,
	PointsBadge,
	PointsTab,
} from './bounty/web/bounty.tsx'
import { WeatherBadge, WeatherHeader, WeatherSummary } from './weather/web/weather.tsx'
import { OutlineSidebar } from './web/outline/outline.tsx'
import { MarkThreadRead } from './web/reads/mark-read.tsx'
import { ReactionsFooter } from './web/reactions/reactions.tsx'
import { RevivalDivider, RevivedBadge } from './web/revive/revive.tsx'
import { AcceptAction, AcceptedMark, SolutionPin, SolvedBadge } from './web/solved/solved.tsx'

export const webPlugins = defineWebPlugins({
	'forum-reactions': { slots: { 'post.footer': ReactionsFooter } },
	'forum-revive': { slots: { 'thread.badges': RevivedBadge, 'post.before': RevivalDivider } },
	'forum-reads': { slots: { 'thread.view': MarkThreadRead } },
	'forum-outline': { slots: { 'thread.sidebar': OutlineSidebar } },
	'forum-solved': {
		slots: {
			'post.actions': AcceptAction,
			'post.footer': AcceptedMark,
			'post.after': SolutionPin,
			'thread.badges': SolvedBadge,
		},
	},
	'forum-mentions': {
		editor: () => import('./web/mentions/editor.ts').then((module) => module.mentionsEditor),
	},
	'forum-quotes': {
		slots: {
			'post.actions': ForwardAction,
			'thread.sidebar': QuotedBySidebar,
			'post.embeds': QuoteCards,
		},
	},
	'forum-annotations': {
		slots: {
			'thread.header': AnnotationToggle,
			'post.footer': AnnotationFooter,
			'thread.view': AnnotationLayer,
		},
	},
	'forum-forks': {
		slots: {
			'post.actions': ForkAction,
			'post.before': ForkedFromBanner,
			'post.footer': ForkedToFooter,
		},
	},
	'forum-tags': {
		slots: { 'home.sidebar': HotTags },
		pages: [tagPage],
		editor: () => import('./tags/web/editor.ts').then((module) => module.tagsEditor),
	},
	'forum-collections': {
		slots: { 'post.actions': SaveAction, 'user.profile.tabs': ProfileCollections },
		pages: [collectionPage],
	},
	'forum-bounty': {
		slots: {
			'composer.toolbar': BountyToolbarButton,
			'post.actions': AwardBountyAction,
			'thread.badges': BountyBadge,
			'post.after': BountyBanner,
			'user.header': PointsBadge,
			'user.profile.tabs': PointsTab,
		},
	},
	'forum-weather': {
		slots: {
			'category.header': WeatherHeader,
			'category.badges': WeatherBadge,
			'home.sidebar': WeatherSummary,
		},
	},
})

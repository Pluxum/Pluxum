// Frontend entry of @pluxum/quotes: one spec per extension ID this package serves. The host mounts
// an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { ForwardAction, QuoteCards, QuotedBySidebar } from './web/quotes/quotes.tsx'

export const webPlugins = defineWebPlugins({
	'forum-quotes': {
		slots: {
			'post.actions': ForwardAction,
			'thread.sidebar': QuotedBySidebar,
			'post.embeds': QuoteCards,
		},
	},
})

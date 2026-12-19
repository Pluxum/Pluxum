// Frontend entry of @pluxum/integrations: one spec per extension ID this package serves. The host
// mounts an extension's components only while `/meta` lists it.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { FediverseTab } from './activitypub/web/activitypub/activitypub.tsx'
import {
	AgentsSettingsTab,
	BotBadge,
	SimilarThreadsHint,
	ThreadSummarySidebar,
	TranslateAction,
} from './agents/web/agents/agents.tsx'

export const webPlugins = defineWebPlugins({
	'forum-activitypub': { slots: { 'user.profile.tabs': FediverseTab } },
	'forum-agents': {
		slots: {
			'user.header': BotBadge,
			'user.profile.tabs': AgentsSettingsTab,
			'thread.sidebar': ThreadSummarySidebar,
			'post.actions': TranslateAction,
			'composer.toolbar': SimilarThreadsHint,
		},
	},
})

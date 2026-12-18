// Frontend entry of @pluxum/agents: the bot badge, the agents settings tab, the thread summary,
// translation and the similar-threads hint. The host mounts them only while `/meta` lists forum-agents.
import { defineWebPlugins } from '@pluxum/sdk/web'

import {
	AgentsSettingsTab,
	BotBadge,
	SimilarThreadsHint,
	ThreadSummarySidebar,
	TranslateAction,
} from './web/agents/agents.tsx'

export const webPlugins = defineWebPlugins({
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

import { startTransition, StrictMode } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { HydratedRouter } from 'react-router/dom'

import { expectHydration } from './lib/hydration'
import { loadInstalledWebPlugins } from './lib/installed-plugins'
import { resilientFetch } from './lib/resilient-fetch'
import { guardViewTransitions } from './lib/view-transition'
import { loadWebPlugins } from './lib/web-plugins'

guardViewTransitions()

// Plugin web entries must be in place before hydration, so the first client render matches the
// server's. Otherwise this is React Router's default client entry.
async function hydrate(): Promise<void> {
	await Promise.all([loadWebPlugins(), loadInstalledWebPlugins()])
	expectHydration()
	startTransition(() => {
		hydrateRoot(
			document,
			<StrictMode>
				<HydratedRouter unstable_fetch={resilientFetch} />
			</StrictMode>,
		)
	})
}

void hydrate()

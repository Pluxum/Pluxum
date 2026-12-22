import type { PluxumRuntime } from '@pluxum/runtime'
import type { InProcessFetch } from '@pluxum/runtime/http'
import type { ImportMapData } from '@pluxum/runtime/web'
import { createContext } from 'react-router'

import type { HostRoutes } from './lib/page-conflicts.server'

export interface PluxumServerContext {
	readonly apiFetch: InProcessFetch
	readonly runtime: PluxumRuntime
	readonly epoch: number
	/** The host's shared browser modules; null in development, where Vite resolves them. */
	readonly importMap: ImportMapData | null
	/** The routes of the server build, to tell which addresses the host itself serves. */
	readonly hostRoutes: () => Promise<HostRoutes>
}

export const pluxumServerContext: ReturnType<typeof createContext<PluxumServerContext>> =
	createContext<PluxumServerContext>()

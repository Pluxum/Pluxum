import type { PluxumRuntime } from '@pluxum/runtime'
import type { InProcessFetch } from '@pluxum/runtime/http'
import type { ImportMapData } from '@pluxum/runtime/web'
import { createContext } from 'react-router'

export interface PluxumServerContext {
	readonly apiFetch: InProcessFetch
	readonly runtime: PluxumRuntime
	readonly epoch: number
	/** The host's shared browser modules; null in development, where Vite resolves them. */
	readonly importMap: ImportMapData | null
}

export const pluxumServerContext: ReturnType<typeof createContext<PluxumServerContext>> =
	createContext<PluxumServerContext>()

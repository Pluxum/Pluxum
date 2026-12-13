import type { PluxumRuntime } from '@pluxum/runtime'
import type { InProcessFetch } from '@pluxum/runtime/http'
import { createContext } from 'react-router'

export interface PluxumServerContext {
	readonly apiFetch: InProcessFetch
	readonly runtime: PluxumRuntime
	readonly epoch: number
}

export const pluxumServerContext: ReturnType<typeof createContext<PluxumServerContext>> =
	createContext<PluxumServerContext>()
